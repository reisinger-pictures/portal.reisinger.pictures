<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Support\BrandRegistry;
use Illuminate\Testing\TestResponse;

/**
 * #94/D-124 — der echte Monatsabschluss tritt nach dem Upload der signierten
 * Monatsfassung ein. Vorher ist `closed` nicht beanspruchbar; der Endpunkt
 * antwortet mit 422, die Ansicht sperrt den Knopf und nennt den Grund.
 *
 * Eine bloße Signatur-Erfassung ohne PDF-Fassung genügt nicht, ein Beleg aus
 * einem anderen Monat oder Brand ebenso wenig.
 */
class EaMonthCloseSignatureApiTest extends EaBookkeepingTestCase
{
    private function close(string $token, int $year = 2026, int $month = 5): TestResponse
    {
        return $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/close', ['year' => $year, 'month' => $month]);
    }

    private function month(string $token, int $year = 2026, int $month = 5): TestResponse
    {
        return $this->withHeaders($this->bearer($token))
            ->getJson(sprintf('/api/management/ea/month?year=%d&month=%d', $year, $month));
    }

    public function test_closing_without_the_signed_pdf_is_rejected_before_any_status_change(): void
    {
        $token = $this->tokenFor();

        $response = $this->close($token);

        $response->assertUnprocessable()
            ->assertJsonPath('blocked', 'signed_pdf')
            ->assertJsonPath('year', 2026)
            ->assertJsonPath('month', 5);

        $this->assertStringContainsString('signierte PDF-Fassung', (string) $response->json('message'));

        $this->assertDatabaseCount('ea_monthly_reports', 0);
        $this->assertSame(0, EaAuditLog::where('action', 'month_closed')->count());
    }

    public function test_a_signature_record_alone_is_not_the_signed_pdf(): void
    {
        $token = $this->tokenFor();

        EaSignature::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'provider' => 'signaturdienst',
            'status' => 'signed',
            'signed_at' => now(),
        ]);

        $this->close($token)->assertUnprocessable()->assertJsonPath('blocked', 'signed_pdf');

        $this->assertDatabaseCount('ea_monthly_reports', 0);
    }

    public function test_a_signed_monthly_pdf_from_another_month_does_not_count(): void
    {
        $token = $this->tokenFor();
        $this->signedMonthlyPdf(2026, 4);

        $this->close($token)->assertUnprocessable()->assertJsonPath('blocked', 'signed_pdf');
    }

    public function test_a_signed_monthly_pdf_from_another_brand_does_not_count(): void
    {
        $token = $this->tokenFor();

        EaDocument::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026,
            'month' => 5,
            'original_name' => 'Berichtigung-monthly-2026-05.pdf',
            'storage_path' => 'ea/srp/foreign.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => str_pad('c', 64, '0'),
            'status' => 'signed',
            'signed_storage_path' => 'ea/srp/foreign-signed.pdf',
            'signed_sha256' => str_pad('d', 64, '0'),
            'signed_mime_type' => 'application/pdf',
            'signed_size_bytes' => 10,
            'signed_at' => now(),
        ]);

        $this->close($token)->assertUnprocessable()->assertJsonPath('blocked', 'signed_pdf');
    }

    public function test_closing_is_allowed_once_the_signed_monthly_pdf_exists(): void
    {
        $token = $this->tokenFor();
        $this->signedMonthlyPdf(2026, 5);

        $this->close($token)
            ->assertOk()
            ->assertJsonPath('report.status', 'closed');

        $this->assertDatabaseHas('ea_monthly_reports', [
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'status' => 'closed',
        ]);
        $this->assertSame(1, EaAuditLog::where('action', 'month_closed')->count());
    }

    public function test_the_month_view_exposes_the_signature_precondition(): void
    {
        $token = $this->tokenFor();

        $unsigned = $this->month($token)->assertOk();
        $unsigned->assertJsonPath('signature.signed_pdf', false);
        $unsigned->assertJsonPath('close.allowed', false);
        $unsigned->assertJsonPath('close.blockers.0.code', 'SIGNED_PDF');
        $this->assertStringContainsString(
            'signierte PDF-Fassung',
            (string) $unsigned->json('close.blockers.0.message'),
        );

        $this->signedMonthlyPdf(2026, 5);

        $signed = $this->month($token)->assertOk();
        $signed->assertJsonPath('signature.signed_pdf', true);
        $signed->assertJsonPath('close.allowed', true);
        $signed->assertJsonPath('close.blockers', []);
    }

    /**
     * Altbestand: ein `closed` ohne signierte Fassung wird nicht als echter
     * Abschluss bestätigt. Der Replay bleibt 422, der Status unverändert und
     * es entsteht kein zweiter Audit-Eintrag.
     */
    public function test_a_legacy_closed_month_without_proof_is_not_confirmed(): void
    {
        $token = $this->tokenFor();

        $report = EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'status' => 'closed',
            'closed_at' => now()->subDay(),
        ]);

        $this->close($token)->assertUnprocessable()->assertJsonPath('blocked', 'signed_pdf');

        $this->assertSame('closed', $report->refresh()->status);
        $this->assertSame(0, EaAuditLog::where('action', 'month_closed')->count());
    }
}
