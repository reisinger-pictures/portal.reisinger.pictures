<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Support\BrandRegistry;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;

/**
 * Portal #91 — Signatur und Monatsbericht verlangen zu jeder Buchung einen
 * Beleg. Ein Beleg ist eine `EaDocument`-Zeile mit derselben `receipt_no` im
 * selben Brand, demselben Jahr und demselben Monat; eine selbst erstellte
 * interne Ausgabe zählt genauso wie ein Upload, und der Signaturstatus des
 * Belegs ist unerheblich. Eine gleiche Belegnummer aus einem anderen Monat deckt die
 * Buchung nicht.
 */
class EaMonthCompletenessApiTest extends EaBookkeepingTestCase
{
    /** Symfony 8 setzt bei Test-Uploads keinen Multipart-Content-Type mehr. */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
    }

    private function entry(string $receiptNo = 'R-1', ?string $brand = null, int $year = 2026, int $month = 5): EaEntry
    {
        return EaEntry::create([
            'brand' => $brand ?? BrandRegistry::currentId(),
            'year' => $year,
            'month' => $month,
            'direction' => 'expense',
            'kind_type' => 'Material', 'category' => 'Material',
            'e1a_code' => '9230',
            'business_share' => 100,
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'description' => 'Belegpflichtiger Aufwand',
            'receipt_no' => $receiptNo,
        ]);
    }

    private function document(
        string $receiptNo,
        ?string $brand = null,
        string $status = 'uploaded',
        int $year = 2026,
        int $month = 5,
    ): EaDocument {
        return EaDocument::create([
            'brand' => $brand ?? BrandRegistry::currentId(),
            'year' => $year,
            'month' => $month,
            'receipt_no' => $receiptNo,
            'original_name' => $receiptNo.'.pdf',
            'storage_path' => 'ea/'.($brand ?? BrandRegistry::currentId()).'/'.$receiptNo.'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => str_pad($receiptNo, 64, '0'),
            'status' => $status,
        ]);
    }

    /** @param array<string, mixed> $overrides */
    private function sign(string $token, array $overrides = []): TestResponse
    {
        return $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', array_merge([
                'year' => 2026,
                'month' => 5,
                'provider' => 'TestSign',
                'status' => 'signed',
            ], $overrides));
    }

    public function test_signature_without_entries_is_allowed(): void
    {
        $response = $this->sign($this->tokenFor());

        $response->assertOk()->assertJsonPath('signature.status', 'signed');
    }

    public function test_signature_is_blocked_when_an_entry_has_no_document(): void
    {
        $this->entry('R-1');

        $response = $this->sign($this->tokenFor());

        $response->assertUnprocessable()
            ->assertJsonPath('count', 1)
            ->assertJsonPath('missing_receipts', ['R-1']);

        $this->assertStringContainsString('interne Ausgabe', (string) $response->json('message'));
        $this->assertSame(1, $response->json('count'));
        $this->assertNotEmpty($response->json('error'));
        $this->assertDatabaseCount('ea_signatures', 0);
    }

    public function test_signature_is_allowed_after_uploading_a_document_with_the_matching_receipt_no(): void
    {
        $this->entry('R-100');
        $token = $this->tokenFor();

        $this->sign($token)->assertUnprocessable();

        $upload = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('beleg.pdf', 10, 'application/pdf'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-100',
        ]);
        $upload->assertCreated();

        $this->sign($token)->assertOk()->assertJsonPath('signature.status', 'signed');

        // Eine vollständige, bereits signierte Monatsangabe bleibt idempotent.
        $this->sign($token)->assertOk();
        $this->assertDatabaseCount('ea_signatures', 1);
    }

    public function test_unsigned_document_satisfies_the_gate(): void
    {
        $this->entry('R-2');
        $this->document('R-2', status: 'uploaded');

        $this->sign($this->tokenFor())->assertOk();
    }

    public function test_a_document_with_the_interne_ausgabe_receipt_no_counts(): void
    {
        $this->entry('EB-1');
        $this->document('EB-1')->update(['original_name' => 'Eigenbeleg.pdf']);

        $token = $this->tokenFor();

        $this->sign($token)->assertOk();

        $this->assertDatabaseHas('ea_documents', ['receipt_no' => 'EB-1', 'original_name' => 'Eigenbeleg.pdf']);
    }

    /**
     * F10-Regression: der echte Endpunkt erzeugt Buchung und Beleg; die
     * generierte Belegnummer deckt genau ihren Monat. Dieselbe Nummer in einem
     * anderen Monat bleibt unbelegt. #384: Beleg und Nummer entstehen erst in
     * der Abschlussvorbereitung des Buchungsmonats.
     */
    public function test_the_generated_interne_ausgabe_covers_only_its_own_month(): void
    {
        $token = $this->tokenFor();

        $created = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', [
                'year' => 2026,
                'month' => 5,
                'day' => 17,
                'description' => 'Porto ohne Fremdbeleg',
                'amount_cents' => 350,
                'business_share' => 100,
            ])
            ->assertCreated();

        $this->assertNull($created->json('entry.receipt_no'));

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026, 'month' => 5])
            ->assertOk()
            ->assertJsonPath('prepared.ia', 1);

        $receiptNo = EaEntry::forCurrentBrand()
            ->findOrFail((int) $created->json('entry.id'))->receipt_no;
        $this->assertIsString($receiptNo);

        // Der eigene Monat ist vollständig.
        $this->sign($token)->assertOk();

        // Eine Buchung mit derselben Nummer in einem anderen Monat ist es nicht.
        $this->entry($receiptNo, year: 2026, month: 6);

        $this->sign($token, ['month' => 6])
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', [$receiptNo])
            ->assertJsonPath('count', 1);
    }

    public function test_document_from_another_month_does_not_satisfy_the_gate(): void
    {
        $this->entry('R-7', year: 2026, month: 6);
        $this->document('R-7', year: 2026, month: 5);

        $this->sign($this->tokenFor(), ['month' => 6])
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['R-7'])
            ->assertJsonPath('count', 1);
    }

    public function test_documents_of_another_brand_do_not_satisfy_the_gate(): void
    {
        $this->entry('R-3');
        $this->document('R-3', brand: self::OTHER_BRAND);

        $this->sign($this->tokenFor())->assertUnprocessable()->assertJsonPath('missing_receipts', ['R-3']);
    }

    public function test_entry_without_receipt_no_falls_back_to_its_id(): void
    {
        $entry = $this->entry('');

        $this->sign($this->tokenFor())
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', [$entry->id])
            ->assertJsonPath('count', 1);
    }

    public function test_missing_receipts_are_reported_once_and_sorted(): void
    {
        $this->entry('R-9');
        $this->entry('R-2');
        $this->entry('R-2');

        $this->sign($this->tokenFor())
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['R-2', 'R-9'])
            ->assertJsonPath('count', 2);
    }

    public function test_monthly_pdf_is_blocked_when_the_month_is_incomplete(): void
    {
        $this->entry('R-4');
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/pdf/month?year=2026&month=5');

        $response->assertUnprocessable()
            ->assertJsonPath('count', 1)
            ->assertJsonPath('missing_receipts', ['R-4']);
    }

    public function test_monthly_pdf_is_rendered_when_the_month_is_complete(): void
    {
        $this->entry('R-5');
        $this->document('R-5');
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/pdf/month?year=2026&month=5');

        $response->assertOk();
        $this->assertSame('application/pdf', $response->headers->get('Content-Type'));
        $this->assertStringStartsWith('%PDF', (string) $response->getContent());
    }

    public function test_foreign_brand_entries_do_not_count_as_missing(): void
    {
        $this->entry('R-6', brand: self::OTHER_BRAND);

        $this->sign($this->tokenFor())->assertOk();
    }
}
