<?php

declare(strict_types=1);

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\Role;
use App\Models\User;
use App\Services\ModelFileStore;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Issue #522: a staff member saves a signer's verified identity document on a
 * CRM customer (find-or-create by normalized e-mail within the contract brand)
 * so it can be reused later. The contract document is copied, never shared.
 */
final class ContractSignerCustomerSaveTest extends TestCase
{
    use RefreshDatabase;

    private string $documentBytes;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
        Storage::fake(BoundFileEncryption::DISK);
        config(['file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32))]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();

        $file = UploadedFile::fake()->image('ausweis.png', 20, 20);
        $bytes = file_get_contents($file->getRealPath() ?: $file->getPathname());
        $this->documentBytes = is_string($bytes) ? $bytes : '';
    }

    public function test_a_customer_is_matched_by_normalized_email_within_the_brand(): void
    {
        [$contract, $signer, $document] = $this->contractWithDocument();
        $existing = Customer::factory()->create([
            'brand' => Brand::B2B,
            'name' => 'Anna Müller',
            'email' => 'anna@example.test',
        ]);
        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => 'ANNA@Example.TEST',
        ]);

        $response->assertOk();
        $response->assertJsonPath('success', true);
        $response->assertJsonPath('customer.id', $existing->getKey());
        $response->assertJsonPath('created', false);
        $this->assertSame(1, Customer::query()->count());

        $fresh = $existing->fresh();
        $this->assertNotNull($fresh->identity_document_path);
        $this->assertNotSame($document->storage_path, $fresh->identity_document_path);
        $this->assertSame(hash('sha256', $this->documentBytes), $fresh->identity_document_sha256);
        $this->assertNotNull($fresh->identity_document_uploaded_at);
        $this->assertTrue(Storage::disk(BoundFileEncryption::DISK)->exists((string) $fresh->identity_document_path));
        $this->assertSame($this->documentBytes, app(ModelFileStore::class)->getDecrypted((string) $fresh->identity_document_path));

        // The explicit save links the party to the customer for later reuse.
        $this->assertSame($existing->getKey(), $signer->fresh()->customer_id);
    }

    public function test_without_email_a_new_customer_is_created_only_after_confirmation_with_a_duplicate_warning(): void
    {
        [$contract, $signer] = $this->contractWithDocument();
        $sameName = Customer::factory()->create([
            'brand' => Brand::B2B,
            'name' => 'Anna Müller',
            'email' => null,
        ]);
        $customersBefore = Customer::query()->count();
        $auditsBefore = ContractAuditLog::query()->count();

        $unconfirmed = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
        ]);

        $unconfirmed->assertStatus(422);
        $unconfirmed->assertJsonPath('reason', 'confirmation_required');
        $unconfirmed->assertJsonPath('duplicates.0.id', $sameName->getKey());
        $this->assertSame($customersBefore, Customer::query()->count());
        $this->assertSame($auditsBefore, ContractAuditLog::query()->count());
        $this->assertNull($sameName->fresh()->identity_document_path);

        $confirmed = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'name' => 'Anna Müller',
            'confirm_create_without_email' => true,
        ]);

        $confirmed->assertOk();
        $confirmed->assertJsonPath('created', true);
        $this->assertNotNull($confirmed->json('duplicate_warning'));
        $this->assertStringContainsString('Anna Müller', (string) $confirmed->json('duplicate_warning'));
        $this->assertSame($customersBefore + 1, Customer::query()->count());
        $this->assertNull($sameName->fresh()->identity_document_path);
        $this->assertNotNull(Customer::query()->find($confirmed->json('customer.id'))?->identity_document_path);
    }

    public function test_a_customer_of_another_brand_is_never_touched(): void
    {
        [$contract, $signer] = $this->contractWithDocument();
        $foreign = Customer::factory()->create([
            'brand' => 'srp',
            'name' => 'Anna Müller',
            'email' => 'anna@example.test',
        ]);

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => 'anna@example.test',
        ]);

        $response->assertOk();
        $response->assertJsonPath('created', true);
        $this->assertNotSame($foreign->getKey(), $response->json('customer.id'));
        $this->assertNull($foreign->fresh()->identity_document_path);
    }

    /**
     * @return iterable<string, array{string, array<string, mixed>}>
     */
    public static function unusableDocuments(): iterable
    {
        yield 'rejected' => ['status', ['status' => 'rejected']];
        yield 'age not ok' => ['age_ok', ['age_ok' => false]];
        yield 'invalidated' => ['invalidated_at', ['invalidated_at' => '2026-01-01 00:00:00']];
    }

    #[DataProvider('unusableDocuments')]
    public function test_only_a_verified_document_may_be_linked(string $message, array $overrides): void
    {
        [$contract, $signer] = $this->contractWithDocument($overrides);
        $customersBefore = Customer::query()->count();
        $auditsBefore = ContractAuditLog::query()->count();

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => 'anna@example.test',
        ]);

        $response->assertStatus(422);
        $response->assertJsonPath('reason', 'not_verified');
        $response->assertJsonPath('error', 'Für diesen Unterzeichner liegt kein gültiges, verifiziertes Ausweisdokument vor.');
        $this->assertSame($customersBefore, Customer::query()->count());
        $this->assertSame($auditsBefore, ContractAuditLog::query()->count());
        $this->assertSame([], Storage::disk(BoundFileEncryption::DISK)->allFiles('customer-identity'));
        $this->assertNotEmpty(
            Storage::disk(BoundFileEncryption::DISK)->allFiles(),
            $message.': the contract document itself stays untouched',
        );
    }

    public function test_the_customer_copy_survives_the_contract_document(): void
    {
        [$contract, $signer, $document] = $this->contractWithDocument();

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => 'copy@example.test',
        ]);
        $response->assertOk();

        $customerPath = (string) Customer::query()->findOrFail($response->json('customer.id'))->identity_document_path;
        $this->assertNotSame($document->storage_path, $customerPath);

        // Invalidating/removing the contract document must not break the copy.
        Storage::disk(BoundFileEncryption::DISK)->delete((string) $document->storage_path);

        $this->assertTrue(Storage::disk(BoundFileEncryption::DISK)->exists($customerPath));
        $this->assertSame($this->documentBytes, app(ModelFileStore::class)->getDecrypted($customerPath));
    }

    public function test_the_response_never_leaks_a_storage_path(): void
    {
        [$contract, $signer, $document] = $this->contractWithDocument();

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => 'leak@example.test',
        ]);

        $response->assertOk();
        $body = $response->getContent();
        $customerPath = (string) Customer::query()->findOrFail($response->json('customer.id'))->identity_document_path;
        $this->assertStringNotContainsString('storage_path', $body);
        $this->assertStringNotContainsString((string) $document->storage_path, $body);
        $this->assertStringNotContainsString($customerPath, $body);
    }

    public function test_the_save_is_audited_with_customer_and_document_ids(): void
    {
        [$contract, $signer, $document] = $this->contractWithDocument();
        $admin = $this->createUser('super_admin', 'rp');

        $response = $this->saveAs($admin, $contract, $signer, [
            'save' => true,
            'email' => 'audit@example.test',
        ]);
        $response->assertOk();

        $saved = ContractAuditLog::query()->where('action', 'customer_saved')->sole();
        $this->assertSame($contract->getKey(), $saved->contract_id);
        $this->assertSame($signer->getKey(), $saved->contract_signer_id);
        $this->assertSame($admin->getKey(), $saved->details['actor_id']);
        $this->assertSame($response->json('customer.id'), $saved->details['customer_id']);
        $this->assertTrue($saved->details['customer_created']);
        $this->assertSame('created', $saved->details['matched_by']);

        $linked = ContractAuditLog::query()->where('action', 'customer_identity_linked')->sole();
        $this->assertSame($signer->getKey(), $linked->contract_signer_id);
        $this->assertSame($response->json('customer.id'), $linked->details['customer_id']);
        $this->assertSame($document->getKey(), $linked->details['document_id']);
    }

    public function test_a_replaced_customer_document_is_removed_after_the_commit(): void
    {
        [$contract, $signer] = $this->contractWithDocument();
        $files = app(ModelFileStore::class);
        $oldPath = 'customer-identity/old/identity.png';
        $files->putEncrypted($oldPath, $this->documentBytes);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => 'replace@example.test',
            'identity_document_path' => $oldPath,
            'identity_document_sha256' => hash('sha256', $this->documentBytes),
            'identity_document_uploaded_at' => now()->subDay(),
        ]);

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => 'replace@example.test',
        ]);

        $response->assertOk();
        $fresh = $customer->fresh();
        $this->assertNotSame($oldPath, $fresh->identity_document_path);
        $this->assertFalse(Storage::disk(BoundFileEncryption::DISK)->exists($oldPath));
        $this->assertTrue(Storage::disk(BoundFileEncryption::DISK)->exists((string) $fresh->identity_document_path));
    }

    public function test_save_false_is_rejected_without_writing(): void
    {
        [$contract, $signer] = $this->contractWithDocument();

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => false,
            'email' => 'anna@example.test',
        ]);

        $response->assertStatus(422);
        $this->assertSame(0, Customer::query()->count());
        $this->assertSame(0, ContractAuditLog::query()->count());
    }

    public function test_a_signer_of_another_contract_is_not_found(): void
    {
        [$contract] = $this->contractWithDocument();
        [, $foreignSigner] = $this->contractWithDocument();

        $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $foreignSigner, [
            'save' => true,
            'email' => 'anna@example.test',
        ])->assertStatus(404);
    }

    /**
     * @return iterable<string, array{string, ?string, int}>
     */
    public static function forbiddenActors(): iterable
    {
        yield 'admin is not super admin' => ['admin', 'rp', 403];
        yield 'foreign brand super admin' => ['super_admin', 'srp', 403];
    }

    #[DataProvider('forbiddenActors')]
    public function test_roles_and_brand_isolation_are_enforced(string $role, ?string $brand, int $expected): void
    {
        [$contract, $signer] = $this->contractWithDocument();

        $this->saveAs($this->createUser($role, $brand), $contract, $signer, [
            'save' => true,
            'email' => 'anna@example.test',
        ])->assertStatus($expected);

        $this->assertSame(0, Customer::query()->count());
        $this->assertSame(0, ContractAuditLog::query()->count());
    }

    public function test_an_unbranded_super_admin_may_save(): void
    {
        [$contract, $signer] = $this->contractWithDocument();

        $this->saveAs($this->createUser('super_admin', null), $contract, $signer, [
            'save' => true,
            'email' => 'anna@example.test',
        ])->assertOk();
    }

    /**
     * @param  array<string, mixed>  $documentOverrides
     * @return array{0: Contract, 1: ContractSigner, 2: ContractIdentityDocument}
     */
    private function contractWithDocument(array $documentOverrides = []): array
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
            'billing_details' => null,
            'join_token' => 'customer-save-join-'.bin2hex(random_bytes(4)),
            'identity_document_required' => true,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Anna Müller',
            'email' => 'anna@example.test',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'status' => 'joined',
        ]);
        $document = ContractIdentityDocument::query()->create(array_merge([
            'brand' => 'rp',
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $signer->getKey(),
            'storage_path' => '',
            'mime_type' => 'image/png',
            'size_bytes' => strlen($this->documentBytes),
            'sha256' => hash('sha256', $this->documentBytes),
            'status' => 'verified',
            'reason' => null,
            'name_matches' => true,
            'birthdate_valid' => true,
            'age_ok' => true,
            'checked_at' => now(),
        ], $documentOverrides));

        $path = 'contracts/rp/'.$contract->getKey().'/identity/'.$document->getKey().'.png';
        $document->forceFill(['storage_path' => $path])->save();
        app(BoundFileEncryption::class)->store($path, $this->documentBytes, 'rp', (string) $document->getKey());

        return [$contract, $signer, $document];
    }

    private function createUser(string $role, ?string $brand): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role]));

        return $user;
    }

    /**
     * @param  array<string, mixed>  $body
     */
    private function saveAs(User $user, Contract $contract, ContractSigner $signer, array $body)
    {
        return $this->withHeaders([
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($user),
            'Accept' => 'application/json',
        ])->postJson(
            '/api/management/contracts/'.$contract->getKey()
            .'/signers/'.$signer->getKey().'/customer',
            $body,
        );
    }
}
