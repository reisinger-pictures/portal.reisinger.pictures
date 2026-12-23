<?php

declare(strict_types=1);

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Models\Contract;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\ModelProfile;
use App\Services\Ea\EaReceiptOcrService;
use App\Services\ModelFileStore;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * Issue #351: a staff-selected profile/customer document is taken over into the
 * sign flow, but only after the same OCR verification against the signer's
 * name runs again. A stored document never satisfies the gate on its own.
 */
final class ContractIdentityTakeoverTest extends TestCase
{
    use RefreshDatabase;

    private const TOKEN = 'identity-takeover-token';

    private const NAME = 'Anna Müller';

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
        Mail::fake();
        Storage::fake(BoundFileEncryption::DISK);
        config(['file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32))]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();
    }

    public function test_a_verified_profile_document_is_taken_over_and_unlocks_signing(): void
    {
        $source = $this->customerWithDocument(ModelProfile::class);
        [$contract] = $this->contractWithSource($source);
        $this->fakeOcr($this->validText());

        $this->signRequest($contract)->assertOk();

        $document = ContractIdentityDocument::query()->sole();
        $this->assertSame('verified', $document->status);
        $this->assertSame('profile_age_proof', $document->source);
        $this->assertSame($source->getKey(), $document->source_customer_id);
        $this->assertTrue($document->signer->is($this->signer));
        $this->assertDatabaseHas('contract_signers', ['personal_token' => self::TOKEN, 'status' => 'signed']);
    }

    public function test_a_customer_level_document_is_used_when_the_profile_has_none(): void
    {
        $source = Customer::factory()->create(['brand' => Brand::B2B]);
        $source->forceFill([
            'identity_document_path' => $this->storeDocument($source),
            'identity_document_sha256' => hash('sha256', $this->pngContents()),
            'identity_document_uploaded_at' => now(),
        ])->save();
        [$contract] = $this->contractWithSource($source);
        $this->fakeOcr($this->validText());

        $this->signRequest($contract)->assertOk();

        $document = ContractIdentityDocument::query()->sole();
        $this->assertSame('customer_document', $document->source);
        $this->assertSame($source->getKey(), $document->source_customer_id);
    }

    public function test_the_takeover_still_requires_a_matching_name(): void
    {
        $source = $this->customerWithDocument(ModelProfile::class);
        [$contract] = $this->contractWithSource($source);
        $this->fakeOcr("Bernd Schmidt\nGeburtsdatum: 15.05.1990");

        $this->signRequest($contract)->assertStatus(422);

        $this->assertDatabaseCount('contract_identity_documents', 0);
        $this->assertDatabaseHas('contract_signers', ['personal_token' => self::TOKEN, 'status' => 'joined']);
        Mail::assertNothingSent();
    }

    public function test_a_source_from_another_brand_is_ignored(): void
    {
        $source = $this->customerWithDocument(ModelProfile::class, null);
        [$contract] = $this->contractWithSource($source);
        $this->fakeOcr($this->validText());

        $this->signRequest($contract)->assertStatus(422);
        $this->assertDatabaseCount('contract_identity_documents', 0);
    }

    public function test_an_already_verified_signers_document_is_not_duplicated(): void
    {
        $source = $this->customerWithDocument(ModelProfile::class);
        [$contract] = $this->contractWithSource($source);
        $this->fakeOcr($this->validText());

        $first = ContractIdentityDocument::create([
            'brand' => Brand::B2B,
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $this->signer->getKey(),
            'storage_path' => $this->storeDocument($source),
            'mime_type' => 'image/png',
            'size_bytes' => strlen($this->pngContents()),
            'sha256' => hash('sha256', $this->pngContents()),
            'status' => 'verified',
            'reason' => null,
            'name_matches' => true,
            'birthdate_valid' => true,
            'age_ok' => true,
            'checked_at' => now(),
            'source' => 'signer_upload',
        ]);

        $this->signRequest($contract)->assertOk();

        $this->assertSame(1, ContractIdentityDocument::query()->count());
        $this->assertSame('signer_upload', $first->fresh()->source);
    }

    public function test_a_rejected_sign_leaves_no_takeover_row_or_file(): void
    {
        $source = $this->customerWithDocument(ModelProfile::class);
        [$contract] = $this->contractWithSource($source);
        $this->fakeOcr($this->validText());

        $this->postJson('/api/contracts/sign/'.self::TOKEN, [
            'accept_contract' => true,
            'content_version' => $contract->content_version + 1,
        ])->assertStatus(409);

        $this->assertDatabaseCount('contract_identity_documents', 0);
        $this->assertSame([], Storage::disk(BoundFileEncryption::DISK)->allFiles('contracts'));
    }

    public function test_a_second_sign_attempt_does_not_duplicate_the_taken_over_document(): void
    {
        $source = $this->customerWithDocument(ModelProfile::class);
        [$contract] = $this->contractWithSource($source);
        $this->fakeOcr($this->validText());

        // A pending party keeps the contract non-final, so the second attempt
        // really hits the duplicate-signature guard (409) instead of the
        // closed-contract path (410).
        ContractSigner::factory()->invited()->create([
            'contract_id' => $contract->getKey(),
            'roles' => [ContractSigner::CUSTOMER_ROLE],
        ]);

        $this->signRequest($contract)->assertOk();
        $this->signRequest($contract)->assertStatus(409);

        $this->assertSame(1, ContractIdentityDocument::query()->count());
        $this->assertCount(1, Storage::disk(BoundFileEncryption::DISK)->allFiles('contracts'));
    }

    public function test_an_expired_taken_over_document_does_not_satisfy_the_gate(): void
    {
        $source = $this->customerWithDocument(ModelProfile::class);
        [$contract] = $this->contractWithSource($source);
        $this->fakeOcr($this->validText());

        ContractIdentityDocument::create([
            'brand' => Brand::B2B,
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $this->signer->getKey(),
            'storage_path' => 'contracts/rp/'.$contract->getKey().'/identity/expired.png',
            'mime_type' => 'image/png',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'expired'),
            'status' => 'verified',
            'reason' => null,
            'name_matches' => true,
            'birthdate_valid' => true,
            'age_ok' => true,
            'checked_at' => now()->subHours(25),
            'source' => 'customer_document',
            'source_customer_id' => $source->getKey(),
        ]);

        // Without a source the stale row cannot be refreshed; the shared 24h
        // gate applies to taken-over rows exactly like to signer uploads.
        $contract->forceFill(['identity_document_source_customer_id' => null])->save();

        $this->signRequest($contract)->assertStatus(422);
        $this->assertDatabaseHas('contract_signers', ['personal_token' => self::TOKEN, 'status' => 'joined']);
    }

    public function test_the_sign_payload_reports_a_document_on_file_without_exposing_it(): void
    {
        $source = $this->customerWithDocument(ModelProfile::class);
        $this->contractWithSource($source);

        $response = $this->getJson('/api/contracts/sign/'.self::TOKEN);

        $response->assertOk()
            ->assertJsonPath('contract.identity_document_on_file', true);

        // Presence only: no path, no customer id, no name of the source.
        $body = (string) $response->getContent();
        $this->assertStringNotContainsString('model-age-proofs', $body);
        $this->assertStringNotContainsString($source->getKey(), $body);
        $this->assertStringNotContainsString($source->name, $body);
    }

    public function test_the_sign_payload_hides_the_source_when_the_flag_is_off(): void
    {
        $source = $this->customerWithDocument(ModelProfile::class);
        [$contract] = $this->contractWithSource($source);
        $contract->forceFill(['identity_document_required' => false])->save();

        $this->getJson('/api/contracts/sign/'.self::TOKEN)
            ->assertOk()
            ->assertJsonPath('contract.identity_document_on_file', false);
    }

    private ContractSigner $signer;

    /**
     * @param  class-string<ModelProfile>  $profileModel
     */
    private function customerWithDocument(string $profileModel, ?Brand $brand = Brand::B2B): Customer
    {
        $customer = Customer::factory()->create(['brand' => $brand]);
        $path = $this->storeDocument($customer);

        $profileModel::factory()->create([
            'customer_id' => $customer->getKey(),
            'age_proof_path' => $path,
            'age_proof_uploaded_at' => now(),
        ]);

        return $customer;
    }

    private function storeDocument(Customer $customer): string
    {
        $path = 'model-age-proofs/'.$customer->getKey().'/proof-'.bin2hex(random_bytes(4)).'.png';
        app(ModelFileStore::class)->putEncrypted($path, $this->pngContents());

        return $path;
    }

    /** @return array{0: Contract, 1: ContractSigner} */
    private function contractWithSource(Customer $source): array
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'closes_at' => null,
            'identity_document_required' => true,
            'identity_document_source_customer_id' => $source->getKey(),
        ]);

        $this->signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => self::NAME,
            'personal_token' => self::TOKEN,
            'status' => 'joined',
        ]);

        return [$contract, $this->signer];
    }

    private function signRequest(Contract $contract)
    {
        return $this->postJson('/api/contracts/sign/'.self::TOKEN, [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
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

    private function pngContents(): string
    {
        $image = imagecreatetruecolor(20, 20);
        ob_start();
        imagepng($image);

        return (string) ob_get_clean();
    }
}
