<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Enums\Brand;
use App\Enums\UserRole;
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
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Issue #351: an identity document on the customer record. The file is
 * encrypted on the private disk; API responses expose presence flags only.
 */
final class CustomerIdentityDocumentTest extends TestCase
{
    use RefreshDatabase;

    private User $superAdmin;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
        Storage::fake(BoundFileEncryption::DISK);
        config(['file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32))]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();

        $this->superAdmin = User::factory()->create(['brand' => Brand::B2B]);
        $this->superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
    }

    public function test_upload_stores_an_encrypted_document_and_exposes_only_flags(): void
    {
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $file = $this->png();

        $response = $this->upload($customer, $file);

        $response->assertOk();
        $response->assertJsonPath('customer.has_identity_document', true);
        $response->assertJsonMissingPath('customer.identity_document_path');

        $customer->refresh();
        $this->assertTrue($customer->hasIdentityDocument());
        $this->assertSame(
            hash('sha256', app(ModelFileStore::class)->getDecrypted($customer->identity_document_path)),
            $customer->identity_document_sha256,
        );
        $this->assertNotNull($customer->identity_document_uploaded_at);
        $this->assertTrue(app(ModelFileStore::class)->isEncrypted($customer->identity_document_path));
        $this->assertStringNotContainsString(
            $customer->identity_document_path,
            $response->getContent(),
        );
    }

    public function test_foreign_brand_customer_is_not_found(): void
    {
        $customer = Customer::factory()->create(['brand' => null]);

        $this->upload($customer, $this->png())->assertNotFound();
        $this->assertFalse($customer->fresh()->hasIdentityDocument());
    }

    public function test_invalid_mime_is_rejected_without_storage(): void
    {
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->upload($customer, UploadedFile::fake()->create('ausweis.txt', 1, 'text/plain'))
            ->assertStatus(422);

        $this->assertFalse($customer->fresh()->hasIdentityDocument());
        $this->assertSame([], Storage::disk(BoundFileEncryption::DISK)->allFiles());
    }

    public function test_replacing_the_document_removes_the_previous_encrypted_file(): void
    {
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->upload($customer, $this->png())->assertOk();
        $first = $customer->fresh()->identity_document_path;

        $this->upload($customer, $this->png())->assertOk();
        $second = $customer->fresh()->identity_document_path;

        $this->assertNotSame($first, $second);
        $this->assertFalse(Storage::disk(BoundFileEncryption::DISK)->exists($first));
        $this->assertTrue(Storage::disk(BoundFileEncryption::DISK)->exists($second));
    }

    private function upload(Customer $customer, UploadedFile $file)
    {
        return $this->withHeaders([
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($this->superAdmin),
            'Accept' => 'application/json',
            'Content-Type' => 'multipart/form-data; boundary=customeridentity',
        ])->post('/api/management/customers/'.$customer->getKey().'/identity-document', [
            'document' => $file,
        ]);
    }

    private function png(): UploadedFile
    {
        return UploadedFile::fake()->image('ausweis.png', 20, 20);
    }
}
