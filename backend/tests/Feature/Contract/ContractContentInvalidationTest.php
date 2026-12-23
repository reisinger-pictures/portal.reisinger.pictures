<?php

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Mail\ContractResignRequestMail;
use App\Mail\ContractSignatureConfirmationMail;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractSigner;
use App\Models\Role;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Editing an active contract after a signature discards that signature and
 * starts a 48-hour re-sign window. Once every party signed, the contract is
 * final; an ended signing period rejects edits as well.
 */
class ContractContentInvalidationTest extends TestCase
{
    use RefreshDatabase;

    private function createSuperAdmin(): User
    {
        $user = User::factory()->create();
        $user->roles()->attach(Role::firstOrCreate(['name' => 'super_admin']));

        return $user;
    }

    private function authHeaders(User $user): array
    {
        return [
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($user),
            'Accept' => 'application/json',
        ];
    }

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    private function activeContract(array $attributes = [], bool $pendingParty = true): Contract
    {
        $contract = Contract::factory()->active()->create(array_merge([
            'brand' => Brand::B2B,
            'available_roles' => ['Model', 'Fotograf'],
            'terms_html' => '<p>Alt</p>',
        ], $attributes));

        // A contract is final once every party signed; keep one party pending
        // so the tests below exercise the edit/invalidation path.
        if ($pendingParty) {
            ContractSigner::factory()->invited()->create(['contract_id' => $contract->id]);
        }

        return $contract;
    }

    public function test_editing_after_a_signature_discards_it_and_starts_a_resign_window(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = $this->activeContract(['closes_at' => now()->addWeek()]);
        $signed = ContractSigner::factory()->signed()->create(['contract_id' => $contract->id]);
        $pending = ContractSigner::factory()->invited()->create(['contract_id' => $contract->id]);
        $version = (int) $contract->content_version;

        $this->withHeaders($this->authHeaders($user))
            ->putJson("/api/management/contracts/{$contract->id}", ['terms_html' => '<p>Neu</p>'])
            ->assertOk();

        $fresh = $contract->fresh();
        $this->assertSame($version + 1, (int) $fresh->content_version);
        $this->assertSame('<p>Neu</p>', $fresh->terms_html);
        $this->assertNotNull($fresh->resign_deadline_at);
        $this->assertTrue($fresh->resign_deadline_at->isAfter(now()->addHours(47)));

        $this->assertSame('joined', $signed->fresh()->status);
        $this->assertNull($signed->fresh()->signed_at);
        $this->assertSame('invited', $pending->fresh()->status);

        Mail::assertQueued(ContractResignRequestMail::class, 1);
        Mail::assertQueued(
            ContractResignRequestMail::class,
            fn (ContractResignRequestMail $mail): bool => $mail->hasTo($signed->email)
                && $mail->reason === 'content_changed',
        );

        $this->assertDatabaseHas('contract_audit_logs', [
            'contract_id' => $contract->id,
            'contract_signer_id' => $signed->id,
            'action' => 'resign_deadline_restarted',
        ]);
    }

    public function test_a_contract_signed_by_every_party_is_final(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = $this->activeContract(['closes_at' => now()->addWeek()], pendingParty: false);
        // Finality requires a customer party (#509), so the creator and a
        // customer both sign here.
        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'signed_at' => now()->subMinute(),
        ]);
        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'signed_at' => now(),
        ]);
        $version = (int) $contract->content_version;
        $auditCount = ContractAuditLog::query()->where('contract_id', $contract->id)->count();

        $this->withHeaders($this->authHeaders($user))
            ->putJson("/api/management/contracts/{$contract->id}", ['terms_html' => '<p>Neu</p>'])
            ->assertStatus(403)
            ->assertJsonPath('error', 'Alle Parteien haben unterschrieben. Der Vertrag ist endgültig und kann nicht mehr bearbeitet werden.');

        $this->assertSame('<p>Alt</p>', $contract->fresh()->terms_html);
        $this->assertSame($version, (int) $contract->fresh()->content_version);
        $this->assertSame($auditCount, ContractAuditLog::query()->where('contract_id', $contract->id)->count());
        Mail::assertNothingQueued();
    }

    public function test_an_ended_signing_period_rejects_edits(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = $this->activeContract(['closes_at' => now()->subDay()]);
        ContractSigner::factory()->invited()->create(['contract_id' => $contract->id]);

        $this->withHeaders($this->authHeaders($user))
            ->putJson("/api/management/contracts/{$contract->id}", ['terms_html' => '<p>Neu</p>'])
            ->assertStatus(403)
            ->assertJsonPath('error', 'Die Signaturphase ist beendet');

        $this->assertSame('<p>Alt</p>', $contract->fresh()->terms_html);
        Mail::assertNothingQueued();
    }

    public function test_a_draft_edit_does_not_start_a_resign_window(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
            'terms_html' => '<p>Alt</p>',
        ]);
        ContractSigner::factory()->invited()->create(['contract_id' => $contract->id]);

        $this->withHeaders($this->authHeaders($user))
            ->putJson("/api/management/contracts/{$contract->id}", ['terms_html' => '<p>Neu</p>'])
            ->assertOk();

        $this->assertNull($contract->fresh()->resign_deadline_at);
        $this->assertSame(0, (int) $contract->fresh()->content_version);
        Mail::assertNothingQueued();
    }

    public function test_a_second_edit_keeps_the_later_resign_deadline(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = $this->activeContract(['closes_at' => now()->addMonth()]);
        ContractSigner::factory()->signed()->create(['contract_id' => $contract->id]);
        $later = now()->addDays(5);
        $contract->forceFill(['resign_deadline_at' => $later])->save();

        $this->withHeaders($this->authHeaders($user))
            ->putJson("/api/management/contracts/{$contract->id}", ['terms_html' => '<p>Neu</p>'])
            ->assertOk();

        $this->assertTrue($contract->fresh()->resign_deadline_at->isAfter(now()->addDays(4)));
    }

    public function test_a_queued_confirmation_is_not_delivered_after_the_signature_was_discarded(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = $this->activeContract(['closes_at' => now()->addWeek()]);
        $signer = ContractSigner::factory()->signed()->create(['contract_id' => $contract->id]);
        $confirmation = new ContractSignatureConfirmationMail(
            $contract,
            $signer,
            (int) $contract->content_version,
        );

        $this->assertTrue($confirmation->isStillDeliverable());

        $this->withHeaders($this->authHeaders($user))
            ->putJson("/api/management/contracts/{$contract->id}", ['terms_html' => '<p>Neu</p>'])
            ->assertOk();

        // The queued mail renders only when the worker runs; by then the
        // signature is gone and the content version moved.
        $this->assertFalse($confirmation->isStillDeliverable());
    }

    public function test_a_noop_save_does_not_discard_signatures(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = $this->activeContract(['closes_at' => now()->addWeek()]);
        $signed = ContractSigner::factory()->signed()->create(['contract_id' => $contract->id]);
        $version = (int) $contract->content_version;

        $this->withHeaders($this->authHeaders($user))
            ->putJson("/api/management/contracts/{$contract->id}", [
                'terms_html' => '<p>Alt</p>',
                'available_roles' => ['Model', 'Fotograf'],
            ])
            ->assertOk();

        $this->assertSame('signed', $signed->fresh()->status);
        $this->assertNotNull($signed->fresh()->signed_at);
        $this->assertSame($version, (int) $contract->fresh()->content_version);
        $this->assertNull($contract->fresh()->resign_deadline_at);
        Mail::assertNothingQueued();
    }

    public function test_an_empty_billing_object_does_not_discard_signatures(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = $this->activeContract([
            'closes_at' => now()->addWeek(),
            'billing_details' => null,
            'terms_html' => '<p>Alt</p>',
        ]);
        $signed = ContractSigner::factory()->signed()->create(['contract_id' => $contract->id]);

        $this->withHeaders($this->authHeaders($user))
            ->putJson("/api/management/contracts/{$contract->id}", [
                'terms_html' => '<p>Alt</p>',
                'available_roles' => ['Model', 'Fotograf'],
                'billing_details' => [
                    'name' => '', 'company' => '', 'street' => '', 'zip' => '',
                    'city' => '', 'country' => '', 'email' => '', 'uid' => '',
                ],
            ])
            ->assertOk();

        $this->assertSame('signed', $signed->fresh()->status);
        Mail::assertNothingQueued();
    }

    public function test_changing_only_the_signing_period_does_not_discard_signatures(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = $this->activeContract(['closes_at' => now()->addWeek()]);
        $signed = ContractSigner::factory()->signed()->create(['contract_id' => $contract->id]);

        $this->withHeaders($this->authHeaders($user))
            ->putJson("/api/management/contracts/{$contract->id}", ['closes_at' => now()->addWeeks(2)->toIso8601String()])
            ->assertOk();

        $this->assertSame('signed', $signed->fresh()->status);
        Mail::assertNothingQueued();
    }

    public function test_each_signed_party_gets_its_own_resign_mail(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = $this->activeContract(['closes_at' => now()->addWeek()]);
        ContractSigner::factory()->signed()->create(['contract_id' => $contract->id]);
        ContractSigner::factory()->signed()->create(['contract_id' => $contract->id]);

        $this->withHeaders($this->authHeaders($user))
            ->putJson("/api/management/contracts/{$contract->id}", ['terms_html' => '<p>Neu</p>'])
            ->assertOk();

        Mail::assertQueued(ContractResignRequestMail::class, 2);
        $this->assertSame(0, ContractSigner::query()->where('status', 'signed')->count());
    }

    public function test_a_content_reset_signer_may_re_sign_inside_the_window_after_the_period_ended(): void
    {
        $user = $this->createSuperAdmin();
        $contract = $this->activeContract(['closes_at' => now()->addWeek()]);
        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'content-resign-token',
            'roles' => ['Model'],
        ]);

        $this->withHeaders($this->authHeaders($user))
            ->putJson("/api/management/contracts/{$contract->id}", ['terms_html' => '<p>Neu</p>'])
            ->assertOk();

        // The original period ends after the edit; the 48-hour window is the
        // envelope promised in the re-sign mail.
        Contract::query()->whereKey($contract->id)->update(['closes_at' => now()->subMinute()]);

        $this->getJson('/api/contracts/sign/content-resign-token')
            ->assertOk()
            ->assertJsonPath('signer.resign_required', true)
            ->assertJsonPath('signer.resign_reason', 'content');

        $this->postJson('/api/contracts/sign/content-resign-token', [
            'accept_contract' => true,
            'content_version' => (int) $contract->fresh()->content_version,
        ])->assertOk();
    }

    public function test_an_expired_content_resign_deadline_falls_back_to_the_signing_period(): void
    {
        $user = $this->createSuperAdmin();
        $contract = $this->activeContract(['closes_at' => now()->addWeek()]);
        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'content-resign-token',
            'roles' => ['Model'],
        ]);

        $this->withHeaders($this->authHeaders($user))
            ->putJson("/api/management/contracts/{$contract->id}", ['terms_html' => '<p>Neu</p>'])
            ->assertOk();

        Contract::query()->whereKey($contract->id)->update(['resign_deadline_at' => now()->subMinute()]);

        // The content window only extends the period; after it, the normal
        // signing period applies again (here: still open).
        $this->getJson('/api/contracts/sign/content-resign-token')->assertOk();
    }
}
