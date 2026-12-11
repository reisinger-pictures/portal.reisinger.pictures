<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Services\Ea\EaMonthLockService;
use App\Support\BrandRegistry;

/**
 * D-124 / Issue #268: nur signierte Monatsberichte sperren den Monat. Die
 * alten `Berichtigung-monthly-…`-Namen bleiben ohne Umschreiben anerkannt;
 * die neue Berichtigung ist ein eigenes Dokument und zählt nicht.
 */
class EaMonthLockPdfNameTest extends EaBookkeepingTestCase
{
    /**
     * @param  array<string, mixed>  $overrides
     */
    private function document(string $name, array $overrides = []): EaDocument
    {
        return EaDocument::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'original_name' => $name,
            'storage_path' => 'ea/test/'.$name,
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', $name),
            'status' => 'signed',
            'signed_storage_path' => 'ea/test/signed-'.$name,
            'signed_sha256' => hash('sha256', 'signed-'.$name),
            'signed_mime_type' => 'application/pdf',
            'signed_size_bytes' => 10,
            'signed_at' => now(),
        ], $overrides));
    }

    public function test_new_monthly_report_name_counts_as_the_signed_pdf(): void
    {
        $this->document('Monatsbericht-2026-05.pdf');

        $this->assertTrue(app(EaMonthLockService::class)->hasSignedMonthPdf(2026, 5));
        $this->assertNotNull(app(EaMonthLockService::class)->signedMonthlyPdf(2026, 5));

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk()
            ->assertJsonPath('signature.signed_pdf', true);
    }

    public function test_legacy_monthly_report_name_still_counts_as_the_signed_pdf(): void
    {
        $this->document('Berichtigung-monthly-2026-05.pdf');

        $this->assertTrue(app(EaMonthLockService::class)->hasSignedMonthPdf(2026, 5));
    }

    public function test_the_new_berichtigung_name_does_not_count_as_the_signed_pdf(): void
    {
        $this->document('Berichtigung-2026-05.pdf');

        $this->assertFalse(app(EaMonthLockService::class)->hasSignedMonthPdf(2026, 5));

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk()
            ->assertJsonPath('signature.signed_pdf', false);
    }

    public function test_a_monthly_report_without_a_signed_file_does_not_count(): void
    {
        $this->document('Monatsbericht-2026-05.pdf', ['signed_storage_path' => null]);

        $this->assertFalse(app(EaMonthLockService::class)->hasSignedMonthPdf(2026, 5));
    }

    /**
     * @return array<string, mixed>
     */
    private function readinessForMonth(int $month): array
    {
        $readiness = (array) $this->withHeaders($this->bearer($this->tokenFor()))
            ->getJson('/api/management/ea/documents?year=2026')
            ->assertOk()
            ->json('berichtigung_readiness');

        foreach ($readiness as $entry) {
            if ((int) $entry['month'] === $month) {
                return (array) $entry;
            }
        }

        $this->fail("No readiness entry for month {$month}.");
    }

    public function test_a_signed_report_whose_name_month_differs_from_the_column_month_does_not_count(): void
    {
        $this->document('Monatsbericht-2026-01.pdf', ['month' => 2]);

        $service = app(EaMonthLockService::class);
        $this->assertArrayNotHasKey(1, $service->signedMonthlyPdfsForYear(2026));
        $this->assertArrayNotHasKey(2, $service->signedMonthlyPdfsForYear(2026));
        $this->assertNull($service->signedMonthlyPdf(2026, 2));

        $february = $this->readinessForMonth(2);
        $this->assertFalse($february['signed_pdf']);
        $this->assertFalse($february['allowed']);
    }

    public function test_a_matched_signed_report_counts_in_the_year_query_and_readiness(): void
    {
        $matched = $this->document('Monatsbericht-2026-02.pdf', ['month' => 2]);

        $byMonth = app(EaMonthLockService::class)->signedMonthlyPdfsForYear(2026);
        $this->assertSame($matched->id, $byMonth[2]->id ?? null);

        $february = $this->readinessForMonth(2);
        $this->assertTrue($february['signed_pdf']);
    }

    public function test_a_higher_id_mismatched_report_does_not_shadow_the_matched_february_report(): void
    {
        $matched = $this->document('Monatsbericht-2026-02.pdf', ['month' => 2]);
        $this->document('Monatsbericht-2026-01.pdf', ['month' => 2]);

        $byMonth = app(EaMonthLockService::class)->signedMonthlyPdfsForYear(2026);
        $this->assertSame($matched->id, $byMonth[2]->id ?? null);

        $february = $this->readinessForMonth(2);
        $this->assertTrue($february['signed_pdf']);
    }

    public function test_a_monthly_report_of_another_month_or_brand_does_not_count(): void
    {
        $this->document('Monatsbericht-2026-06.pdf', ['month' => 6]);
        $this->document('Monatsbericht-2026-05.pdf', ['brand' => self::OTHER_BRAND]);

        $service = app(EaMonthLockService::class);
        $this->assertFalse($service->hasSignedMonthPdf(2026, 5));
        $this->assertTrue($service->hasSignedMonthPdf(2026, 6));
    }
}
