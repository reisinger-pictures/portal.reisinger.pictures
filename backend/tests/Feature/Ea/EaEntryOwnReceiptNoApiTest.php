<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Support\BrandRegistry;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;

/**
 * #172: a booking may carry the owner's own receipt number next to the
 * system-assigned one. Both are separate fields; the system number is never
 * rewritten, the own number is optional, free text, trimmed to `null` when
 * blank and shown as its own column in the journal and the receipt list.
 */
class EaEntryOwnReceiptNoApiTest extends EaBookkeepingTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
    }

    /** Symphony 8 sends no multipart content type for test uploads. */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    /** @param array<string, mixed> $overrides @return array<string, mixed> */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'year' => 2026,
            'month' => 5,
            'day' => 12,
            'direction' => 'expense',
            'kind_type' => 'Software',
            'category' => 'Software',
            'description' => 'Software-Abo',
            'business_share' => 100,
            'amount_cents' => 1990,
            'receipt_no' => 'EB-2026-001',
        ], $overrides);
    }

    public function test_store_keeps_the_system_number_and_persists_the_own_number_separately(): void
    {
        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/entries', $this->payload([
                'own_receipt_no' => '  PAP-2026-7  ',
            ]))
            ->assertCreated()
            ->assertJsonPath('entry.receipt_no', 'EB-2026-001')
            ->assertJsonPath('entry.own_receipt_no', 'PAP-2026-7');

        $this->assertDatabaseHas('ea_entries', [
            'id' => $response->json('entry.id'),
            'brand' => BrandRegistry::currentId(),
            'receipt_no' => 'EB-2026-001',
            'own_receipt_no' => 'PAP-2026-7',
        ]);
    }

    public function test_store_without_the_own_number_leaves_it_null(): void
    {
        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/entries', $this->payload())
            ->assertCreated()
            ->assertJsonPath('entry.own_receipt_no', null);
    }

    public function test_a_blank_own_number_is_stored_as_null(): void
    {
        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/entries', $this->payload(['own_receipt_no' => '   ']))
            ->assertCreated()
            ->assertJsonPath('entry.own_receipt_no', null);
    }

    public function test_an_own_number_longer_than_64_characters_is_rejected(): void
    {
        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/entries', $this->payload([
                'own_receipt_no' => str_repeat('X', 65),
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('own_receipt_no');
    }

    public function test_update_can_set_clear_and_omit_the_own_number_without_touching_the_receipt(): void
    {
        $token = $this->tokenFor();
        $entry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 12,
            'direction' => 'expense',
            'kind_type' => 'Software',
            'category' => 'Software',
            'description' => 'Software-Abo',
            'business_share' => 100,
            'amount_cents' => 1990,
            'business_amount_cents' => 1990,
            'receipt_no' => 'EB-2026-009',
            'own_receipt_no' => 'PAP-ALT',
        ]);

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/entries/{$entry->id}", $this->payload([
                'category' => 'Software',
                'receipt_no' => 'EB-2026-009',
                'own_receipt_no' => 'PAP-NEU',
            ]))
            ->assertOk()
            ->assertJsonPath('entry.receipt_no', 'EB-2026-009')
            ->assertJsonPath('entry.own_receipt_no', 'PAP-NEU');

        // A PUT without the field keeps the stored own number; only receipt_no
        // and the other required fields are overwritten.
        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/entries/{$entry->id}", $this->payload([
                'category' => 'Software',
                'receipt_no' => 'EB-2026-009',
            ]))
            ->assertOk()
            ->assertJsonPath('entry.own_receipt_no', 'PAP-NEU');

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/entries/{$entry->id}", $this->payload([
                'category' => 'Software',
                'receipt_no' => 'EB-2026-009',
                'own_receipt_no' => '',
            ]))
            ->assertOk()
            ->assertJsonPath('entry.own_receipt_no', null);
    }

    public function test_the_monthly_interne_ausgabe_keeps_its_system_number_and_stores_the_own_number(): void
    {
        $token = $this->tokenFor();
        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', [
                'year' => 2026,
                'month' => 5,
                'day' => 17,
                'description' => 'Porto ohne Fremdbeleg',
                'amount_cents' => 350,
                'business_share' => 100,
                'own_receipt_no' => 'PAP-2026-17',
            ])
            ->assertCreated()
            ->assertJsonPath('entry.own_receipt_no', 'PAP-2026-17');

        // #384: die Buchung entsteht ohne Systemnummer; `IA-<Jahr>-<NNN>`
        // vergibt erst die Abschlussvorbereitung des Buchungsmonats.
        $this->assertNull($response->json('entry.receipt_no'));
        $this->assertNotSame('PAP-2026-17', $response->json('entry.receipt_no'));

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026, 'month' => 5])
            ->assertOk()
            ->assertJsonPath('prepared.ia', 1);

        $entry = EaEntry::forCurrentBrand()->findOrFail((int) $response->json('entry.id'));
        // D-131/#384: neue interne Ausgaben kommen aus dem Kreis `ia`
        // (`IA-<Jahr>-<NNN>`); die eigene Nummer bleibt unverändert daneben.
        // Bereits vergebene `EB-…`-Nummern bleiben unverändert und werden nicht umgenummert.
        $this->assertSame('IA-2026-001', $entry->receipt_no);
        $this->assertSame('PAP-2026-17', $entry->own_receipt_no);
        $this->assertDatabaseHas('ea_documents', ['receipt_no' => 'IA-2026-001']);
    }

    public function test_the_document_list_projects_the_linked_bookings_own_number(): void
    {
        $token = $this->tokenFor();

        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 12,
            'direction' => 'expense',
            'kind_type' => 'Software',
            'business_share' => 100,
            'amount_cents' => 1990,
            'business_amount_cents' => 1990,
            'receipt_no' => 'R-172-DOC',
            'own_receipt_no' => 'PAP-172',
        ]);

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('beleg.pdf', 10, 'application/pdf'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-172-DOC',
        ])->assertCreated();

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/documents?year=2026')
            ->assertOk();

        $document = collect($response->json('documents'))->firstWhere('receipt_no', 'R-172-DOC');
        $this->assertIsArray($document);
        $this->assertSame(['PAP-172'], $document['linked_own_receipt_nos']);

        // A receipt without a linked booking has no own number in the list.
        EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-172-ALONE',
            'original_name' => 'allein.pdf',
            'storage_path' => 'ea/test/allein.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => str_repeat('a', 64),
            'status' => 'uploaded',
        ]);

        $alone = collect($this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/documents?year=2026')
            ->assertOk()
            ->json('documents'))->firstWhere('receipt_no', 'R-172-ALONE');
        $this->assertSame([], $alone['linked_own_receipt_nos']);
    }
}
