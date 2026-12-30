<?php

declare(strict_types=1);

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Mail\ContractClosedMail;
use App\Mail\ContractResignRequestMail;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Models\InvoiceSnapshot;
use App\Models\Role;
use App\Models\User;
use App\Services\Contract\ContractIdentityInvalidationService;
use App\Services\Ea\EaReceiptOcrService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Storage;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Issue #345: invalidation, 48-hour re-sign deadline and cross-cycle invoice
 * idempotency. OCR runs through an injected fixed-text runner, so no Tesseract
 * binary is needed.
 */
final class ContractIdentityInvalidationTest extends TestCase
{
    use RefreshDatabase;

    private const TOKEN = 'resign-personal-token';

    private const NAME = 'Anna Müller';

    private const REASON_CODE = 'document_incorrect';

    private const REASON_TEXT = 'Der Name auf dem Ausweis stimmt nicht mit dem Vertrag überein.';

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
        config(['app.frontend_url' => 'https://portal.example.test']);
        Mail::fake();
        Storage::fake(BoundFileEncryption::DISK);
        config(['file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32))]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();
    }

    /** #367: the resign mail always carries the identity warning in its body. */
    public function test_resign_mail_body_omits_the_identity_warning_for_both_flag_values(): void
    {
        foreach ([true, false] as $identityRequired) {
            $contract = Contract::factory()->create([
                'brand' => Brand::B2B,
                'identity_document_required' => $identityRequired,
            ]);
            $signer = ContractSigner::factory()->create([
                'contract_id' => $contract->getKey(),
                'email' => 'resign-warning-'.($identityRequired ? 'yes' : 'no').'@example.test',
            ]);

            $html = (new ContractResignRequestMail($contract, $signer, now()->addHours(48)))->render();

            $this->assertStringNotContainsString(
                'rechtsverbindliche Altersprüfung',
                $html,
                'identity_document_required='.($identityRequired ? 'true' : 'false'),
            );
        }
    }

    public function test_admin_and_super_admin_are_allowed_and_other_roles_are_forbidden(): void
    {
        [$contract, $signer] = $this->contractWithDocument('active', 'joined');

        $response = $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, $this->validBody());
        $response->assertOk();
        $this->assertPrivateNoStore($response);
        Mail::assertQueued(ContractResignRequestMail::class, 1);

        [$secondContract, $secondSigner] = $this->contractWithDocument('active', 'joined', false, 'super-admin-token');
        $response = $this->invalidateAs($this->createUser('super_admin', 'rp'), $secondContract, $secondSigner, $this->validBody());
        $response->assertOk();
        $this->assertPrivateNoStore($response);
    }

    public function test_super_admin_without_brand_may_invalidate(): void
    {
        [$contract, $signer] = $this->contractWithDocument('active', 'joined');

        $this->invalidateAs($this->createUser('super_admin', null), $contract, $signer, $this->validBody())->assertOk();
    }

    /**
     * @return iterable<string, array{string, ?string}>
     */
    public static function forbiddenActors(): iterable
    {
        yield 'photographer' => ['photographer', 'rp'];
        yield 'org_admin' => ['org_admin', 'rp'];
        yield 'accounting' => ['accounting', 'rp'];
        yield 'admin from a foreign brand' => ['admin', 'srp'];
        yield 'super admin bound to a foreign brand' => ['super_admin', 'srp'];
    }

    #[DataProvider('forbiddenActors')]
    public function test_other_roles_and_foreign_brands_are_forbidden(string $role, ?string $brand): void
    {
        [$contract, $signer] = $this->contractWithDocument('active', 'joined');
        $auditsBefore = ContractAuditLog::query()->count();

        $response = $this->invalidateAs($this->createUser($role, $brand), $contract, $signer, $this->validBody());

        $this->assertSame(403, $response->status());
        $this->assertSame($auditsBefore, ContractAuditLog::query()->count());
        $this->assertDatabaseHas('contract_signers', [
            'id' => $signer->getKey(),
            'status' => 'joined',
        ]);
        Mail::assertNothingQueued();
    }

    public function test_reason_code_and_reason_text_are_required_without_changing_data(): void
    {
        [$contract, $signer] = $this->contractWithDocument('active', 'joined');
        $admin = $this->createUser('admin', 'rp');
        $auditsBefore = ContractAuditLog::query()->count();

        $missing = $this->invalidateAs($admin, $contract, $signer, []);
        $missing->assertStatus(422);
        $this->assertPrivateNoStore($missing);
        $missing->assertJsonPath('errors.reason_code.0', 'Bitte wählen Sie einen Grund aus.');
        $missing->assertJsonPath('errors.reason_text.0', 'Bitte begründen Sie die Ungültigerklärung.');

        $short = $this->invalidateAs($admin, $contract, $signer, [
            'reason_code' => self::REASON_CODE,
            'reason_text' => 'zu kurz',
        ]);
        $short->assertStatus(422);
        $this->assertPrivateNoStore($short);
        $short->assertJsonPath('errors.reason_text.0', 'Die Begründung muss mindestens 10 Zeichen lang sein.');

        $this->assertSame($auditsBefore, ContractAuditLog::query()->count());
        $this->assertDatabaseHas('contract_signers', ['id' => $signer->getKey(), 'status' => 'joined']);
        $this->assertDatabaseHas('contract_identity_documents', [
            'id' => $signer->identityDocuments()->sole()->getKey(),
            'invalidated_at' => null,
        ]);
        $this->assertNull($contract->fresh()->resign_deadline_at);
        Mail::assertNothingQueued();
    }

    public function test_invalidation_reopens_a_closed_contract_with_the_same_link_and_writes_the_audit_trail(): void
    {
        [$contract, $signer, $document] = $this->contractWithDocument('closed', 'signed');
        $joinToken = $contract->join_token;
        $contentVersion = $contract->content_version;
        $admin = $this->createUser('admin', 'rp');

        $response = $this->invalidateAs($admin, $contract, $signer, $this->validBody());

        $response->assertOk();
        $this->assertPrivateNoStore($response);
        $this->assertDatabaseHas('contract_signers', [
            'id' => $signer->getKey(),
            'status' => 'joined',
            'signed_at' => null,
        ]);
        $this->assertDatabaseHas('contract_identity_documents', [
            'id' => $document->getKey(),
            'invalidated_reason' => self::REASON_CODE,
            'invalidated_by' => $admin->getKey(),
        ]);
        $this->assertNotNull($document->fresh()->invalidated_at);
        $fresh = $contract->fresh();
        $this->assertSame('active', $fresh->status);
        $this->assertSame($joinToken, $fresh->join_token);
        $this->assertSame($contentVersion, $fresh->content_version);
        $this->assertNotNull($fresh->resign_deadline_at);

        $hours = now()->diffInHours($fresh->resign_deadline_at);
        $this->assertGreaterThanOrEqual(ContractIdentityInvalidationService::RESIGN_HOURS - 1, $hours);
        $this->assertLessThanOrEqual(ContractIdentityInvalidationService::RESIGN_HOURS + 1, $hours);

        $audit = ContractAuditLog::query()->where('action', 'identity_invalidated')->sole();
        $this->assertSame($signer->getKey(), $audit->contract_signer_id);
        $this->assertSame($admin->getKey(), $audit->details['actor_id']);
        $this->assertSame(self::REASON_CODE, $audit->details['reason_code']);
        $this->assertSame(self::REASON_TEXT, $audit->details['reason_text']);
        $this->assertSame([$document->getKey()], $audit->details['document_ids']);
        $this->assertNotNull($audit->details['invalidated_at']);
        $this->assertNotNull($audit->created_at);
        $this->assertSame(0, ContractAuditLog::query()->where('action', 'resign_deadline_restarted')->count());
    }

    public function test_restart_reopens_a_closed_contract_whose_signer_signed_again(): void
    {
        // #362: after the first invalidation the signer signs again and the
        // contract closes. A later "restart deadline" must reopen the instance
        // instead of leaving it closed with a fresh deadline.
        [$contract, $signer, $document] = $this->contractWithDocument('closed', 'signed');
        Contract::query()->whereKey($contract->getKey())->update([
            'resign_deadline_at' => now()->subHour(),
        ]);
        $admin = $this->createUser('admin', 'rp');

        $this->invalidateAs($admin, $contract, $signer, array_merge($this->validBody(), ['restart' => true]))->assertOk();

        $this->assertDatabaseHas('contract_signers', [
            'id' => $signer->getKey(),
            'status' => 'joined',
            'signed_at' => null,
        ]);
        $this->assertNotNull($document->fresh()->invalidated_at);
        $fresh = $contract->fresh();
        $this->assertSame('active', $fresh->status);
        $this->assertTrue($fresh->resign_deadline_at->isAfter(now()->addHours(47)));

        // The personal link accepts the signer again instead of answering with
        // "Dieser Vertrag nimmt keine Unterschriften mehr an".
        $this->getJson('/api/contracts/sign/'.self::TOKEN)->assertOk();

        $this->assertSame(1, ContractAuditLog::query()->where('action', 'identity_invalidated')->count());
        $restart = ContractAuditLog::query()->where('action', 'resign_deadline_restarted')->sole();
        $this->assertNotNull($restart->details['previous_deadline_at']);
        $this->assertNotNull($restart->details['new_deadline_at']);
        Mail::assertQueued(ContractResignRequestMail::class, 1);
    }

    public function test_exactly_one_resign_mail_uses_the_same_personal_link(): void
    {
        [$contract, $signer] = $this->contractWithDocument('closed', 'signed');

        $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, $this->validBody())->assertOk();

        Mail::assertQueued(ContractResignRequestMail::class, function (ContractResignRequestMail $mail) use ($signer, $contract): bool {
            if (! $mail->hasTo($signer->email)) {
                return false;
            }

            $this->assertStringContainsString($signer->personal_token, $mail->signUrl);
            $this->assertStringContainsString('/contracts/sign/'.$signer->personal_token, $mail->signUrl);
            $this->assertStringNotContainsString($contract->join_token, $mail->signUrl);
            $this->assertSame(
                $contract->fresh()->resign_deadline_at?->copy()->timezone('Europe/Vienna')->format('d.m.Y H:i'),
                $mail->deadlineLabel,
            );

            return true;
        });
        Mail::assertQueued(ContractResignRequestMail::class, 1);
        Mail::assertNotQueued(ContractClosedMail::class);
    }

    public function test_the_old_document_no_longer_unlocks_signing_until_a_fresh_one_is_uploaded(): void
    {
        [$contract, $signer] = $this->contractWithDocument('active', 'joined');
        $this->fakeOcr($this->validText());
        $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, $this->validBody())->assertOk();
        Mail::assertQueued(ContractResignRequestMail::class, 1);

        $this->signRequest($contract)->assertStatus(422)->assertJsonPath(
            'error',
            'Ohne gültigen Ausweis ist keine Unterschrift möglich. Bitte laden Sie zuerst ein Ausweisdokument hoch.',
        );

        $this->uploadRequest()->assertCreated();
        $this->signRequest($contract)->assertOk();
        $this->assertDatabaseHas('contract_signers', [
            'id' => $signer->getKey(),
            'status' => 'signed',
        ]);
        // The deadline is retained as audit evidence, but it only gates
        // signers who have not re-signed.
        $this->assertNotNull($contract->fresh()->resign_deadline_at);
    }

    public function test_an_expired_deadline_returns_410_for_read_and_sign_and_restart_sets_a_new_one(): void
    {
        [$contract, $signer] = $this->contractWithDocument('active', 'joined');
        $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, $this->validBody())->assertOk();
        Contract::query()->whereKey($contract->getKey())->update([
            'resign_deadline_at' => now()->subMinute(),
        ]);

        $expected = 'Die Frist für die erneute Unterschrift ist abgelaufen. Der Betrieb kann die Frist neu starten.';
        $this->getJson('/api/contracts/sign/'.self::TOKEN)->assertStatus(410)->assertJsonPath('error', $expected);
        $this->signRequest($contract)->assertStatus(410)->assertJsonPath('error', $expected);
        $this->assertDatabaseHas('contract_signers', ['id' => $signer->getKey(), 'status' => 'joined']);

        $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, array_merge($this->validBody(), ['restart' => true]))->assertOk();

        $fresh = $contract->fresh();
        $this->assertTrue($fresh->resign_deadline_at->isAfter(now()->addHours(47)));
        $this->assertSame(1, ContractAuditLog::query()->where('action', 'resign_deadline_restarted')->count());
        $restartAudit = ContractAuditLog::query()->where('action', 'resign_deadline_restarted')->sole();
        $this->assertNotNull($restartAudit->details['previous_deadline_at']);
        $this->assertNotNull($restartAudit->details['new_deadline_at']);
    }

    public function test_restart_is_rejected_after_the_signer_signed_again(): void
    {
        [$contract, $signer] = $this->contractWithDocument('active', 'joined');
        // An unsigned photographer party keeps the contract open after the
        // customer re-signs, so the restart check (not an auto-close) answers.
        ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'status' => 'joined',
        ]);
        $this->fakeOcr($this->validText());
        $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, $this->validBody())->assertOk();
        $this->uploadRequest()->assertCreated();
        $this->signRequest($contract)->assertOk();
        $deadline = $contract->fresh()->resign_deadline_at?->toIso8601String();

        $response = $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, array_merge($this->validBody(), ['restart' => true]));

        $response->assertStatus(422)->assertJsonPath(
            'error',
            'Der Unterzeichner hat bereits erneut unterschrieben. Die Frist kann nicht neu gestartet werden.',
        );
        $this->assertSame($deadline, $contract->fresh()->resign_deadline_at?->toIso8601String());
        $this->assertSame(0, ContractAuditLog::query()->where('action', 'resign_deadline_restarted')->count());
        Mail::assertQueued(ContractResignRequestMail::class, 1);
    }

    public function test_repeating_the_invalidation_without_restart_creates_no_duplicate_audit_or_mail(): void
    {
        [$contract, $signer] = $this->contractWithDocument('closed', 'signed');
        $admin = $this->createUser('admin', 'rp');

        $this->invalidateAs($admin, $contract, $signer, $this->validBody())->assertOk();
        $deadline = $contract->fresh()->resign_deadline_at?->toIso8601String();
        Mail::assertQueued(ContractResignRequestMail::class, 1);

        $repeat = $this->invalidateAs($admin, $contract, $signer, $this->validBody());
        $repeat->assertStatus(422)
            ->assertJsonPath('status', ContractIdentityInvalidationService::RESULT_ALREADY_INVALIDATED);
        $this->assertStringContainsString('bereits für ungültig erklärt', (string) $repeat->json('error'));
        $this->assertSame($deadline, $contract->fresh()->resign_deadline_at?->toIso8601String());
        $this->assertSame(1, ContractAuditLog::query()->where('action', 'identity_invalidated')->count());
        $this->assertSame(0, ContractAuditLog::query()->where('action', 'resign_deadline_restarted')->count());
        Mail::assertQueued(ContractResignRequestMail::class, 1);

        $this->invalidateAs($admin, $contract, $signer, array_merge($this->validBody(), ['restart' => true]))->assertOk();
        $this->assertSame(1, ContractAuditLog::query()->where('action', 'identity_invalidated')->count());
        $this->assertSame(1, ContractAuditLog::query()->where('action', 'resign_deadline_restarted')->count());
        Mail::assertQueued(ContractResignRequestMail::class, 2);
        $this->assertTrue($contract->fresh()->resign_deadline_at->isAfter(now()->addHours(47)));
    }

    public function test_the_deadline_gates_only_the_invalidated_signer_of_a_multi_signer_contract(): void
    {
        [$contract, $signer] = $this->contractWithDocument('active', 'signed');
        $otherSigner = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Ben Fotograf',
            'email' => 'ben@example.com',
            'personal_token' => 'second-personal-token',
            'status' => 'joined',
        ]);
        ContractIdentityDocument::query()->create([
            'brand' => 'rp',
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $otherSigner->getKey(),
            'storage_path' => 'contracts/rp/'.$contract->getKey().'/identity/2.png',
            'mime_type' => 'image/png',
            'size_bytes' => 1,
            'sha256' => str_repeat('1', 64),
            'status' => 'verified',
            'reason' => null,
            'name_matches' => true,
            'birthdate_valid' => true,
            'age_ok' => true,
            'checked_at' => now(),
        ]);

        $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, $this->validBody())->assertOk();

        // The payload flag is signer-scoped, so the untouched signer never
        // sees the re-sign hint even though the deadline is contract-wide.
        $this->getJson('/api/contracts/sign/'.self::TOKEN)
            ->assertOk()
            ->assertJsonPath('signer.resign_required', true);
        $this->getJson('/api/contracts/sign/second-personal-token')
            ->assertOk()
            ->assertJsonPath('signer.resign_required', false);

        Contract::query()->whereKey($contract->getKey())->update([
            'resign_deadline_at' => now()->subMinute(),
        ]);

        // The invalidated signer is blocked; the untouched signer is not.
        $this->getJson('/api/contracts/sign/'.self::TOKEN)
            ->assertStatus(410)
            ->assertJsonPath('error', 'Die Frist für die erneute Unterschrift ist abgelaufen. Der Betrieb kann die Frist neu starten.');
        $this->getJson('/api/contracts/sign/second-personal-token')->assertOk();
        $this->postJson('/api/contracts/sign/second-personal-token', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ])->assertOk();
    }

    public function test_restart_on_a_first_invalidation_starts_the_window_without_a_restart_audit(): void
    {
        [$contract, $signer] = $this->contractWithDocument('active', 'joined');

        $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, array_merge(
            $this->validBody(),
            ['restart' => true],
        ))->assertOk();

        $this->assertNotNull($contract->fresh()->resign_deadline_at);
        $this->assertSame(1, ContractAuditLog::query()->where('action', 'identity_invalidated')->count());
        $this->assertSame(0, ContractAuditLog::query()->where('action', 'resign_deadline_restarted')->count());
    }

    public function test_uploading_after_the_deadline_is_rejected_without_creating_a_row(): void
    {
        [$contract, $signer] = $this->contractWithDocument('active', 'joined');
        $this->fakeOcr($this->validText());
        $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, $this->validBody())->assertOk();
        Contract::query()->whereKey($contract->getKey())->update([
            'resign_deadline_at' => now()->subMinute(),
        ]);
        $documentsBefore = ContractIdentityDocument::query()->count();

        $this->uploadRequest()->assertStatus(410)->assertJsonPath(
            'error',
            'Die Frist für die erneute Unterschrift ist abgelaufen. Der Betrieb kann die Frist neu starten.',
        );

        $this->assertSame($documentsBefore, ContractIdentityDocument::query()->count());
    }

    public function test_an_elapsed_signing_period_does_not_shadow_the_resign_window(): void
    {
        [$contract, $signer] = $this->contractWithDocument('active', 'joined');
        Contract::query()->whereKey($contract->getKey())->update([
            'closes_at' => now()->subDay(),
            'expires_at' => now()->subDay(),
        ]);
        $this->fakeOcr($this->validText());

        // Before the invalidation the elapsed period still closes the link.
        $this->getJson('/api/contracts/sign/'.self::TOKEN)->assertStatus(410);

        $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, $this->validBody())->assertOk();

        // The explicit 48-hour window is the authority for this signer.
        $this->getJson('/api/contracts/sign/'.self::TOKEN)->assertOk();
        $this->uploadRequest()->assertCreated();
        $this->signRequest($contract->fresh())->assertOk();
    }

    public function test_a_foreign_snapshot_does_not_set_the_legacy_invoice_marker(): void
    {
        [$contract, $signer] = $this->contractWithDocument('active', 'joined', true);
        Contract::query()->whereKey($contract->getKey())->update(['invoiced_at' => null]);
        InvoiceSnapshot::factory()->create([
            'brand' => 'rp',
            'customer_details' => [InvoiceSnapshot::CONTRACT_ID_KEY => 'another-contract'],
        ]);

        $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, $this->validBody())->assertOk();

        $this->assertNull($contract->fresh()->invoiced_at);
    }

    public function test_close_creates_one_invoice_per_contract_but_one_mail_per_close_round(): void
    {
        $this->useIsolatedDatabaseQueue();
        [$contract, $signer, $document] = $this->contractWithDocument('active', 'joined', true);
        $signer->forceFill(['street' => 'Alte Teststraße 7'])->save();
        $this->fakeOcr($this->validText());
        $admin = $this->createUser('admin', 'rp');
        $superAdmin = $this->createUser('super_admin', null);

        $this->closeAs($superAdmin, $contract)->assertOk();
        $this->assertDatabaseCount('orders', 1);
        $this->assertDatabaseCount('invoice_snapshots', 1);
        $this->assertNotNull($contract->fresh()->invoiced_at);
        Mail::assertQueued(ContractClosedMail::class, 1);
        $frozen = $contract->fresh()->parties_snapshot;
        $this->assertSame('Alte Teststraße 7', $frozen[0]['street']);
        $billingSnapshot = $contract->fresh()->billing_details;

        $this->invalidateAs($admin, $contract, $signer, $this->validBody())->assertOk();
        $this->assertNull($contract->fresh()->parties_snapshot);
        $this->assertSame($billingSnapshot, $contract->fresh()->billing_details);
        $this->postJson('/api/contracts/sign/'.self::TOKEN.'/party-data', [
            'street' => 'Neue Teststraße 8',
        ])->assertOk()
            ->assertJsonPath('party_data.street', 'Neue Teststraße 8')
            ->assertJsonPath('parties.0.street', 'Neue Teststraße 8');
        $this->getJson('/api/contracts/sign/'.self::TOKEN)->assertOk()
            ->assertJsonPath('contract.parties.0.street', 'Neue Teststraße 8');
        $this->uploadRequest()->assertCreated();
        $this->signRequest($contract)->assertOk();
        $this->closeAs($superAdmin, $contract)->assertOk();

        $this->assertDatabaseCount('orders', 1);
        $this->assertDatabaseCount('invoice_snapshots', 1);
        Mail::assertQueued(ContractClosedMail::class, 2);
        $this->assertSame('Neue Teststraße 8', $contract->fresh()->parties_snapshot[0]['street']);
        $this->assertSame($billingSnapshot, $contract->fresh()->billing_details);

        $this->closeAs($superAdmin, $contract)->assertOk();
        $this->assertDatabaseCount('orders', 1);
        $this->assertDatabaseCount('invoice_snapshots', 1);
        Mail::assertQueued(ContractClosedMail::class, 2);
        $this->assertSame(1, ContractIdentityDocument::query()->where('id', $document->getKey())->whereNotNull('invalidated_at')->count());
    }

    public function test_legacy_closed_contract_gets_its_invoice_marker_from_the_existing_snapshot(): void
    {
        $this->useIsolatedDatabaseQueue();
        [$contract, $signer] = $this->contractWithDocument('active', 'joined', true);
        $this->fakeOcr($this->validText());
        $admin = $this->createUser('admin', 'rp');
        $superAdmin = $this->createUser('super_admin', null);

        // Simulate a contract that was closed before V102: the invoice row
        // exists, but the new marker column has never been set.
        $this->closeAs($superAdmin, $contract)->assertOk();
        Contract::query()->whereKey($contract->getKey())->update(['invoiced_at' => null]);
        $snapshot = InvoiceSnapshot::query()->sole();
        $this->assertSame($contract->getKey(), $snapshot->customer_details[InvoiceSnapshot::CONTRACT_ID_KEY]);

        $this->invalidateAs($admin, $contract, $signer, $this->validBody())->assertOk();
        $this->assertNotNull($contract->fresh()->invoiced_at);

        $this->uploadRequest()->assertCreated();
        $this->signRequest($contract)->assertOk();
        $this->closeAs($superAdmin, $contract)->assertOk();

        $this->assertDatabaseCount('orders', 1);
        $this->assertDatabaseCount('invoice_snapshots', 1);
        Mail::assertQueued(ContractClosedMail::class, 2);
    }

    public function test_without_the_identity_flag_the_endpoint_returns_422_and_changes_nothing(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
            'billing_details' => null,
            'closes_at' => null,
            'join_token' => 'resign-join-'.bin2hex(random_bytes(8)),
            'identity_document_required' => false,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => self::NAME,
            'personal_token' => self::TOKEN,
            'status' => 'joined',
        ]);
        $auditsBefore = ContractAuditLog::query()->count();

        $response = $this->invalidateAs($this->createUser('admin', 'rp'), $contract, $signer, $this->validBody());

        $response->assertStatus(422);
        $response->assertJsonPath('error', 'Für diesen Vertrag ist kein Ausweisdokument erforderlich.');
        $this->assertNull($contract->fresh()->resign_deadline_at);
        $this->assertSame($auditsBefore, ContractAuditLog::query()->count());
        Mail::assertNothingQueued();
    }

    public function test_management_response_exposes_identity_state_without_a_storage_path(): void
    {
        [, $signer, $document] = $this->contractWithDocument('closed', 'signed');

        $response = $this->withHeaders($this->authHeaders($this->createUser('super_admin', null)))
            ->getJson('/api/management/contracts/'.$signer->contract_id);

        $response->assertOk();
        $body = $response->getContent();
        $this->assertStringNotContainsString('storage_path', $body);
        $this->assertStringNotContainsString($document->storage_path, $body);
        $response->assertJsonPath('contract.signers.0.identity_document_status', 'verified');
        $response->assertJsonPath('contract.signers.0.identity_document_valid', true);
        $response->assertJsonPath('contract.signers.0.identity_document_invalidated_at', null);
    }

    /**
     * @return array{0: Contract, 1: ContractSigner, 2: ContractIdentityDocument}
     */
    private function contractWithDocument(
        string $contractStatus,
        string $signerStatus,
        bool $priced = false,
        ?string $personalToken = null,
    ): array {
        $contract = Contract::factory()->create([
            'status' => $contractStatus,
            'brand' => Brand::B2B,
            'items' => $priced ? [[
                'type' => 'item', 'description' => 'Leistung', 'notes' => '', 'qty' => 1, 'price' => 10000,
            ]] : [],
            'discounts' => [],
            // One recipient per close round: the signer is also the billing
            // contact, so one close mail is expected.
            'billing_details' => $priced ? ['name' => self::NAME, 'email' => 'anna@example.com'] : null,
            'closes_at' => null,
            'join_token' => 'resign-join-'.bin2hex(random_bytes(8)),
            'identity_document_required' => true,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => self::NAME,
            'email' => 'anna@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'personal_token' => $personalToken ?? self::TOKEN,
            'status' => $signerStatus,
        ]);
        $document = ContractIdentityDocument::query()->create([
            'brand' => 'rp',
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $signer->getKey(),
            'storage_path' => 'contracts/rp/'.$contract->getKey().'/identity/1.png',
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

        return [$contract, $signer, $document];
    }

    private function createUser(string $role, ?string $brand): User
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

    /** @return array{reason_code: string, reason_text: string} */
    private function validBody(): array
    {
        return ['reason_code' => self::REASON_CODE, 'reason_text' => self::REASON_TEXT];
    }

    /** @param array<string, mixed> $body */
    private function invalidateAs(User $user, Contract $contract, ContractSigner $signer, array $body)
    {
        return $this->withHeaders($this->authHeaders($user))->postJson(
            '/api/management/contracts/'.$contract->getKey()
            .'/signers/'.$signer->getKey().'/identity/invalidate',
            $body,
        );
    }

    private function closeAs(User $user, Contract $contract)
    {
        return $this->withHeaders($this->authHeaders($user))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/close');
    }

    private function signRequest(Contract $contract)
    {
        return $this->postJson('/api/contracts/sign/'.self::TOKEN, [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);
    }

    private function uploadRequest()
    {
        return $this->withHeaders(['Content-Type' => 'multipart/form-data; boundary=identityboundary'])
            ->post('/api/contracts/sign/'.self::TOKEN.'/identity-document', [
                'document' => UploadedFile::fake()->image('ausweis.png', 20, 20),
            ]);
    }

    private function fakeOcr(string $text): void
    {
        $this->app->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            static fn (string $bytes): string => $text,
        ));
    }

    private function validText(): string
    {
        return self::NAME."\nGeburtsdatum: 15.05.1990\n";
    }

    private function useIsolatedDatabaseQueue(): void
    {
        config()->set('queue.default', 'database');
        config()->set('queue.connections.database.driver', 'database');
        config()->set('queue.connections.database.connection', config('database.default'));
        config()->set('queue.connections.database.after_commit', false);
    }
}
