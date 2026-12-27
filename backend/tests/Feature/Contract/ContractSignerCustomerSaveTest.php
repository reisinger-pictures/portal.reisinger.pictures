<?php

declare(strict_types=1);

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Jobs\SyncCustomerSearchJob;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\Role;
use App\Models\User;
use App\Services\Contract\ContractPartiesService;
use App\Services\ContractAuditService;
use App\Services\ModelFileStore;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;
use Mockery\MockInterface;
use PHPUnit\Framework\Attributes\DataProvider;
use RuntimeException;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Issue #522: a staff member saves a signer's verified identity document on a
 * CRM customer so it can be reused later. The target is never chosen by client
 * input alone (signer link or the signer's own e-mail), the contract document
 * is copied (never shared) and a replacement needs explicit confirmation.
 */
final class ContractSignerCustomerSaveTest extends TestCase
{
    use RefreshDatabase;

    private const SIGNER_EMAIL = 'anna@example.test';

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
            'email' => self::SIGNER_EMAIL,
        ]);

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => 'ANNA@Example.TEST',
        ]);

        $response->assertOk();
        $this->assertPrivateNoStore($response);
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

    public function test_the_saved_email_must_match_the_signer_email(): void
    {
        [$contract, $signer] = $this->contractWithDocument();
        $other = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => 'other@example.test',
        ]);
        $auditsBefore = ContractAuditLog::query()->count();

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => 'other@example.test',
        ]);

        $response->assertStatus(422);
        $this->assertPrivateNoStore($response);
        $response->assertJsonPath('reason', 'email_mismatch');
        $response->assertJsonPath('error', 'Die eingegebene E-Mail-Adresse stimmt nicht mit der E-Mail-Adresse des Unterzeichners überein.');
        $this->assertNull($other->fresh()->identity_document_path);
        $this->assertNull($signer->fresh()->customer_id);
        $this->assertSame($auditsBefore, ContractAuditLog::query()->count());
        $this->assertSame([], Storage::disk(BoundFileEncryption::DISK)->allFiles('customer-identity'));
    }

    public function test_a_customer_without_signer_email_cannot_be_matched_by_a_typed_email(): void
    {
        [$contract, $signer] = $this->contractWithDocument([], ['email' => null]);
        Customer::factory()->create(['brand' => Brand::B2B, 'email' => 'typed@example.test']);

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => 'typed@example.test',
        ]);

        $response->assertStatus(422);
        $response->assertJsonPath('reason', 'email_mismatch');
        $this->assertSame([], Storage::disk(BoundFileEncryption::DISK)->allFiles('customer-identity'));
    }

    public function test_email_matching_uses_the_unicode_normalizer_on_every_driver(): void
    {
        [$contract, $signer] = $this->contractWithDocument([], ['email' => 'kate@example.test']);
        $legacy = Customer::factory()->create(['brand' => Brand::B2B, 'email' => 'placeholder@example.test']);
        // Legacy rows may predate the write normalizer. The Kelvin sign (K)
        // folds to "k" in mb_strtolower but not in SQLite's ASCII-only LOWER,
        // so only the PHP EmailNormalizer can match this row there.
        DB::table('customers')->where('id', $legacy->getKey())->update(['email' => "\u{212A}ATE@EXAMPLE.TEST"]);

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => 'kate@example.test',
        ]);

        $response->assertOk();
        $response->assertJsonPath('customer.id', $legacy->getKey());
        $this->assertNotNull($legacy->fresh()->identity_document_path);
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
        $unconfirmed->assertJsonPath('confirmation', 'create_without_email');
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
            'email' => self::SIGNER_EMAIL,
        ]);

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
        ]);

        $response->assertOk();
        $response->assertJsonPath('created', true);
        $this->assertNotSame($foreign->getKey(), $response->json('customer.id'));
        $this->assertNull($foreign->fresh()->identity_document_path);
    }

    public function test_linking_by_email_match_copies_customer_fields_only_into_empty_signer_fields(): void
    {
        $existing = Customer::factory()->create([
            'brand' => Brand::B2B,
            'name' => 'Anna Müller',
            'email' => self::SIGNER_EMAIL,
            'company' => 'Kunden GmbH',
            'street' => 'Kundenweg 2',
            'zip' => '80331',
            'city' => 'Kundenstadt',
            'country' => 'DE',
            'uid' => 'ATU12345678',
        ]);
        [$contract, $signer] = $this->contractWithDocument([], [
            'company' => 'Signer GmbH',
            'street' => null,
            'zip' => '   ',
            'city' => 'Signer Stadt',
            'country' => null,
            'uid' => '',
        ]);

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
        ]);

        $response->assertOk();
        $response->assertJsonPath('customer.id', $existing->getKey());
        $response->assertJsonPath('created', false);

        $freshSigner = $signer->fresh();
        $this->assertSame($existing->getKey(), $freshSigner->customer_id);
        // Non-empty signer values are preserved; only empty ones adopt the
        // matched customer's values.
        $this->assertSame('Signer GmbH', $freshSigner->company);
        $this->assertSame('Kundenweg 2', $freshSigner->street);
        $this->assertSame('80331', $freshSigner->zip);
        $this->assertSame('Signer Stadt', $freshSigner->city);
        $this->assertSame('DE', $freshSigner->country);
        $this->assertSame('ATU12345678', $freshSigner->uid);

        // The canonical party block reflects the same result: the adopted
        // street is present and the preserved signer company wins over the
        // matched customer's company.
        $parties = app(ContractPartiesService::class)->forPayload($contract->fresh());
        $this->assertCount(1, $parties);
        $this->assertSame('Kundenweg 2', $parties[0]['street'] ?? null);
        $this->assertSame('Signer GmbH', $parties[0]['company'] ?? null);

        // The copy is one-way: the customer record itself is not rewritten.
        $freshCustomer = $existing->fresh();
        $this->assertSame('Kunden GmbH', $freshCustomer->company);
        $this->assertSame('Kundenweg 2', $freshCustomer->street);
        $this->assertSame('Kundenstadt', $freshCustomer->city);
    }

    public function test_linking_a_newly_created_customer_copies_its_fields_only_into_empty_signer_fields(): void
    {
        [$contract, $signer] = $this->contractWithDocument([], [
            'company' => null,
            'street' => 'Signerstraße 9',
            'zip' => null,
            'city' => 'Signerort',
            'country' => '',
            'uid' => null,
        ]);

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
            'name' => 'Anna Müller',
            'company' => 'Neu GmbH',
            'street' => 'Neuweg 3',
            'zip' => '10115',
            'city' => 'Neustadt',
            'country' => 'AT',
            'uid' => 'ATU87654321',
        ]);

        $response->assertOk();
        $response->assertJsonPath('created', true);
        $createdId = (string) $response->json('customer.id');

        $freshSigner = $signer->fresh();
        $this->assertSame($createdId, $freshSigner->customer_id);
        // Non-empty signer values are preserved even though the created
        // customer carries different ones; the rest adopt the created
        // customer's fields.
        $this->assertSame('Neu GmbH', $freshSigner->company);
        $this->assertSame('Signerstraße 9', $freshSigner->street);
        $this->assertSame('10115', $freshSigner->zip);
        $this->assertSame('Signerort', $freshSigner->city);
        $this->assertSame('AT', $freshSigner->country);
        $this->assertSame('ATU87654321', $freshSigner->uid);

        // The created customer keeps the submitted values untouched: the
        // signer's preserved values are never written back.
        $created = Customer::query()->findOrFail($createdId);
        $this->assertSame('Neu GmbH', $created->company);
        $this->assertSame('Neuweg 3', $created->street);
        $this->assertSame('10115', $created->zip);
        $this->assertSame('Neustadt', $created->city);
        $this->assertSame('AT', $created->country);
        $this->assertSame('ATU87654321', $created->uid);
    }

    public function test_a_foreign_brand_customer_never_copies_its_fields_onto_the_signer(): void
    {
        $foreign = Customer::factory()->create([
            'brand' => 'srp',
            'name' => 'Anna Müller',
            'email' => self::SIGNER_EMAIL,
            'company' => 'Fremd GmbH',
            'street' => 'Fremdweg 1',
            'zip' => '99999',
            'city' => 'Fremdstadt',
            'country' => 'XX',
            'uid' => 'ATU00000000',
        ]);
        [$contract, $signer] = $this->contractWithDocument([], [
            'company' => null,
            'street' => null,
            'zip' => null,
            'city' => null,
            'country' => null,
            'uid' => null,
        ]);

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
        ]);

        // The foreign-brand row is blocked: a new same-brand customer is
        // created instead, and none of the foreign fields reach the signer.
        $response->assertOk();
        $response->assertJsonPath('created', true);
        $this->assertNotSame($foreign->getKey(), $response->json('customer.id'));

        $freshSigner = $signer->fresh();
        $this->assertSame((string) $response->json('customer.id'), $freshSigner->customer_id);
        $this->assertNull($freshSigner->company);
        $this->assertNull($freshSigner->street);
        $this->assertNull($freshSigner->zip);
        $this->assertNull($freshSigner->city);
        $this->assertNull($freshSigner->country);
        $this->assertNull($freshSigner->uid);

        $freshForeign = $foreign->fresh();
        $this->assertSame('Fremd GmbH', $freshForeign->company);
        $this->assertSame('Fremdweg 1', $freshForeign->street);
        $this->assertNull($freshForeign->identity_document_path);
    }

    public function test_the_contract_brand_not_the_ambient_brand_selects_the_customer(): void
    {
        // Ambient context stays B2B while the contract belongs to another brand.
        $this->assertSame('rp', BrandRegistry::currentId());
        [$contract, $signer] = $this->contractWithDocument([], [], 'srp');
        $contractBrandCustomer = Customer::factory()->create([
            'brand' => 'srp',
            'email' => self::SIGNER_EMAIL,
        ]);
        $ambientCustomer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => self::SIGNER_EMAIL,
        ]);

        $response = $this->saveAs($this->createUser('super_admin', null), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
        ]);

        $response->assertOk();
        $response->assertJsonPath('customer.id', $contractBrandCustomer->getKey());
        $this->assertNotNull($contractBrandCustomer->fresh()->identity_document_path);
        $this->assertNull($ambientCustomer->fresh()->identity_document_path);
    }

    public function test_an_existing_signer_link_wins_over_the_email(): void
    {
        $linked = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => 'linked@example.test',
        ]);
        $byEmail = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => self::SIGNER_EMAIL,
        ]);
        [$contract, $signer] = $this->contractWithDocument([], ['customer_id' => $linked->getKey()]);

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
        ]);

        $response->assertOk();
        $response->assertJsonPath('customer.id', $linked->getKey());
        $this->assertNotNull($linked->fresh()->identity_document_path);
        $this->assertNull($byEmail->fresh()->identity_document_path);
        $this->assertSame($linked->getKey(), $signer->fresh()->customer_id);
    }

    public function test_a_foreign_brand_signer_link_is_refused(): void
    {
        $foreign = Customer::factory()->create(['brand' => 'srp', 'email' => 'foreign@example.test']);
        [$contract, $signer] = $this->contractWithDocument([], ['customer_id' => $foreign->getKey()]);
        $auditsBefore = ContractAuditLog::query()->count();

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
        ]);

        $response->assertStatus(422);
        $response->assertJsonPath('reason', 'customer_conflict');
        $this->assertNull($foreign->fresh()->identity_document_path);
        $this->assertSame($auditsBefore, ContractAuditLog::query()->count());
        $this->assertSame([], Storage::disk(BoundFileEncryption::DISK)->allFiles('customer-identity'));
    }

    public function test_a_photographer_party_is_rejected(): void
    {
        [$contract, $signer] = $this->contractWithDocument([], ['party_kind' => ContractSigner::PARTY_PHOTOGRAPHER]);
        $auditsBefore = ContractAuditLog::query()->count();

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
        ]);

        $response->assertStatus(422);
        $response->assertJsonPath('reason', 'not_customer_party');
        $this->assertNull($signer->fresh()->customer_id);
        $this->assertSame(0, Customer::query()->count());
        $this->assertSame($auditsBefore, ContractAuditLog::query()->count());
    }

    public function test_non_uuid_ids_are_not_found(): void
    {
        [$contract, $signer] = $this->contractWithDocument();
        $user = $this->createUser('super_admin', 'rp');
        $headers = [
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($user),
            'Accept' => 'application/json',
        ];

        $this->withHeaders($headers)
            ->postJson('/api/management/contracts/not-a-uuid/signers/'.$signer->getKey().'/customer', ['save' => true])
            ->assertStatus(404);

        $this->withHeaders($headers)
            ->postJson('/api/management/contracts/'.$contract->getKey().'/signers/not-a-uuid/customer', ['save' => true])
            ->assertStatus(404);

        $this->assertSame(0, Customer::query()->count());
    }

    /**
     * @return iterable<string, array{string, array<string, mixed>}>
     */
    public static function unusableDocuments(): iterable
    {
        yield 'rejected' => ['status', ['status' => 'rejected']];
        yield 'age not ok' => ['age_ok', ['age_ok' => false]];
        yield 'invalidated' => ['invalidated_at', ['invalidated_at' => '2026-01-01 00:00:00']];
        yield 'never checked' => ['checked_at', ['checked_at' => null]];
    }

    #[DataProvider('unusableDocuments')]
    public function test_only_a_verified_document_may_be_linked(string $message, array $overrides): void
    {
        [$contract, $signer] = $this->contractWithDocument($overrides);
        $customersBefore = Customer::query()->count();
        $auditsBefore = ContractAuditLog::query()->count();

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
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

    public function test_a_document_of_another_signer_is_not_used(): void
    {
        [$contract, $verifiedSigner] = $this->contractWithDocument();
        $otherSigner = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Bernd Kunde',
            'email' => 'bernd@example.test',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'status' => 'joined',
        ]);

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $otherSigner, [
            'save' => true,
            'email' => 'bernd@example.test',
        ]);

        $response->assertStatus(422);
        $response->assertJsonPath('reason', 'not_verified');
        $this->assertNotNull($verifiedSigner->fresh());
        $this->assertSame(0, Customer::query()->count());
        $this->assertSame([], Storage::disk(BoundFileEncryption::DISK)->allFiles('customer-identity'));
    }

    public function test_an_unreadable_document_is_rejected(): void
    {
        [$contract, $signer, $document] = $this->contractWithDocument();
        Storage::disk(BoundFileEncryption::DISK)->delete((string) $document->storage_path);
        $auditsBefore = ContractAuditLog::query()->count();

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
        ]);

        $response->assertStatus(422);
        $response->assertJsonPath('reason', 'document_unreadable');
        $response->assertJsonPath('error', 'Das Ausweisdokument konnte nicht gelesen werden.');
        $this->assertSame(0, Customer::query()->count());
        $this->assertSame($auditsBefore, ContractAuditLog::query()->count());
    }

    public function test_the_customer_copy_survives_the_contract_document(): void
    {
        [$contract, $signer, $document] = $this->contractWithDocument();

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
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
            'email' => self::SIGNER_EMAIL,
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
            'email' => self::SIGNER_EMAIL,
        ]);
        $response->assertOk();

        $saved = ContractAuditLog::query()->where('action', 'customer_saved')->sole();
        $this->assertSame($contract->getKey(), $saved->contract_id);
        $this->assertSame($signer->getKey(), $saved->contract_signer_id);
        $this->assertSame($admin->getKey(), $saved->details['actor_id']);
        $this->assertSame($response->json('customer.id'), $saved->details['customer_id']);
        $this->assertTrue($saved->details['customer_created']);
        $this->assertSame('created', $saved->details['matched_by']);
        $this->assertFalse($saved->details['replaced_identity_document']);

        $linked = ContractAuditLog::query()->where('action', 'customer_identity_linked')->sole();
        $this->assertSame($signer->getKey(), $linked->contract_signer_id);
        $this->assertSame($response->json('customer.id'), $linked->details['customer_id']);
        $this->assertSame($document->getKey(), $linked->details['document_id']);
        $this->assertNull($linked->details['replaced_document_sha256']);
        $this->assertNull($linked->details['replaced_document_uploaded_at']);
    }

    public function test_replacing_an_existing_document_requires_confirmation_and_is_audited(): void
    {
        [$contract, $signer] = $this->contractWithDocument();
        $files = app(ModelFileStore::class);
        $oldPath = 'customer-identity/old/identity.png';
        $files->putEncrypted($oldPath, $this->documentBytes);
        $oldSha = hash('sha256', $this->documentBytes);
        $oldUploadedAt = now()->subDay()->startOfSecond();
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => self::SIGNER_EMAIL,
            'identity_document_path' => $oldPath,
            'identity_document_sha256' => $oldSha,
            'identity_document_uploaded_at' => $oldUploadedAt,
        ]);
        $auditsBefore = ContractAuditLog::query()->count();

        $preview = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
        ]);

        $preview->assertStatus(422);
        $preview->assertJsonPath('reason', 'confirmation_required');
        $preview->assertJsonPath('confirmation', 'replace_identity_document');
        $preview->assertJsonPath('existing_document.customer_id', $customer->getKey());
        $preview->assertJsonPath('existing_document.sha256', $oldSha);
        $this->assertNotNull($preview->json('existing_document.uploaded_at'));
        $this->assertSame($oldPath, $customer->fresh()->identity_document_path);
        $this->assertTrue(Storage::disk(BoundFileEncryption::DISK)->exists($oldPath));
        $this->assertSame($auditsBefore, ContractAuditLog::query()->count());

        $confirmed = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
            'replace_identity_document' => true,
        ]);

        $confirmed->assertOk();
        $fresh = $customer->fresh();
        $this->assertNotSame($oldPath, $fresh->identity_document_path);
        $this->assertFalse(Storage::disk(BoundFileEncryption::DISK)->exists($oldPath));
        $this->assertTrue(Storage::disk(BoundFileEncryption::DISK)->exists((string) $fresh->identity_document_path));

        $linked = ContractAuditLog::query()->where('action', 'customer_identity_linked')->sole();
        $this->assertTrue($linked->details['replacement_confirmed']);
        $this->assertSame($oldSha, $linked->details['replaced_document_sha256']);
        $this->assertSame($oldUploadedAt->toIso8601String(), $linked->details['replaced_document_uploaded_at']);
    }

    public function test_a_rollback_removes_the_written_copy(): void
    {
        [$contract, $signer, $document] = $this->contractWithDocument();
        $this->mock(ContractAuditService::class, function (MockInterface $mock): void {
            $mock->shouldReceive('log')->andThrow(new RuntimeException('audit unavailable'));
        });

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
        ]);

        $response->assertStatus(500);
        $this->assertSame(0, Customer::query()->count());
        $this->assertSame(0, ContractAuditLog::query()->count());
        $this->assertSame([], Storage::disk(BoundFileEncryption::DISK)->allFiles('customer-identity'));
        $this->assertTrue(Storage::disk(BoundFileEncryption::DISK)->exists((string) $document->storage_path));
    }

    public function test_customer_search_sync_is_deferred_until_after_the_commit(): void
    {
        Queue::fake();
        [$contract, $signer] = $this->contractWithDocument();

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
        ]);
        $response->assertOk();
        $customerId = (string) $response->json('customer.id');

        Queue::assertPushed(SyncCustomerSearchJob::class, 1);
        Queue::assertPushed(
            SyncCustomerSearchJob::class,
            static fn (SyncCustomerSearchJob $job): bool => $job->customerId() === $customerId
                && $job->operation() === SyncCustomerSearchJob::INDEX,
        );

        // A rejected request writes no customer and must not queue an index.
        $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => true,
            'email' => 'other@example.test',
        ])->assertStatus(422);
        Queue::assertPushed(SyncCustomerSearchJob::class, 1);
    }

    public function test_save_false_is_rejected_without_writing(): void
    {
        [$contract, $signer] = $this->contractWithDocument();

        $response = $this->saveAs($this->createUser('super_admin', 'rp'), $contract, $signer, [
            'save' => false,
            'email' => self::SIGNER_EMAIL,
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
            'email' => self::SIGNER_EMAIL,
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
            'email' => self::SIGNER_EMAIL,
        ])->assertStatus($expected);

        $this->assertSame(0, Customer::query()->count());
        $this->assertSame(0, ContractAuditLog::query()->count());
    }

    public function test_an_unbranded_super_admin_may_save(): void
    {
        [$contract, $signer] = $this->contractWithDocument();

        $this->saveAs($this->createUser('super_admin', null), $contract, $signer, [
            'save' => true,
            'email' => self::SIGNER_EMAIL,
        ])->assertOk();
    }

    /**
     * @param  array<string, mixed>  $documentOverrides
     * @param  array<string, mixed>  $signerOverrides
     * @return array{0: Contract, 1: ContractSigner, 2: ContractIdentityDocument}
     */
    private function contractWithDocument(
        array $documentOverrides = [],
        array $signerOverrides = [],
        string $contractBrand = 'rp',
    ): array {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => $contractBrand,
            'items' => [],
            'discounts' => [],
            'billing_details' => null,
            'join_token' => 'customer-save-join-'.bin2hex(random_bytes(4)),
            'identity_document_required' => true,
        ]);
        $signer = ContractSigner::factory()->create(array_merge([
            'contract_id' => $contract->getKey(),
            'name' => 'Anna Müller',
            'email' => self::SIGNER_EMAIL,
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'status' => 'joined',
        ], $signerOverrides));
        $document = ContractIdentityDocument::query()->create(array_merge([
            'brand' => $contractBrand,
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

        $path = 'contracts/'.$contractBrand.'/'.$contract->getKey().'/identity/'.$document->getKey().'.png';
        $document->forceFill(['storage_path' => $path])->save();
        app(BoundFileEncryption::class)->store($path, $this->documentBytes, $contractBrand, (string) $document->getKey());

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
