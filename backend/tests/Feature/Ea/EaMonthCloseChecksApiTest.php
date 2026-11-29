<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Support\BrandRegistry;
use Illuminate\Testing\TestResponse;

/**
 * #125/D-118 — der Monatsabschluss ist blockiert, solange ein Check des Monats
 * `ok === false` meldet. Die Prüfung nutzt dieselbe Quelle wie
 * `GET /ea/month`; die Belegprüfung (D-105) bleibt eine zusätzliche,
 * unabhängige Sperre. Info-Checks mit `ok: true` blockieren nicht.
 */
class EaMonthCloseChecksApiTest extends EaBookkeepingTestCase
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

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function entry(array $overrides = []): EaEntry
    {
        return EaEntry::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 5,
            'direction' => 'expense',
            'kind_type' => 'Software',
            'category' => 'Software',
            'e1a_code' => '9190',
            'business_share' => 100,
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'description' => 'Abo',
            'receipt_no' => 'R-CHECK-1',
        ], $overrides));
    }

    private function document(string $receiptNo, int $year = 2026, int $month = 5): EaDocument
    {
        return EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => $year,
            'month' => $month,
            'receipt_no' => $receiptNo,
            'original_name' => $receiptNo.'.pdf',
            'storage_path' => 'ea/test/'.$receiptNo.'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'doc-'.$receiptNo.'-'.$year.'-'.$month),
            'status' => 'uploaded',
        ]);
    }

    public function test_a_failed_line_check_blocks_the_close_and_names_the_code(): void
    {
        // Belegnummer fehlt → der RECEIPT-Check ist false.
        $this->entry(['receipt_no' => null, 'description' => 'Ohne Belegnummer']);
        $this->signedMonthlyPdf(2026, 5);
        $token = $this->tokenFor();

        $response = $this->close($token);

        $response->assertUnprocessable()
            ->assertJsonPath('blocked', 'checks')
            ->assertJsonPath('count', 1)
            ->assertJsonPath('failed_checks.0.code', 'RECEIPT');

        $this->assertStringContainsString('RECEIPT', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_monthly_reports', 0);
        $this->assertSame(0, EaAuditLog::where('action', 'month_closed')->count());
    }

    /**
     * Alte Einnahmen ohne Belegnummer tauchen in den Monats-Warnungen auf und
     * blockieren den Abschluss nach D-118 wie eine Ausgabe ohne Beleg.
     */
    public function test_an_income_entry_without_a_receipt_number_blocks_the_close(): void
    {
        $this->entry([
            'direction' => 'income',
            'kind_type' => 'Dienstleistung',
            'category' => 'Dienstleistung',
            'e1a_code' => '9040',
            'description' => 'Honorar',
            'receipt_no' => null,
        ]);
        $this->signedMonthlyPdf(2026, 5);
        $token = $this->tokenFor();

        $month = $this->month($token)->assertOk();
        $month->assertJsonPath('close.allowed', false)
            ->assertJsonPath('close.blockers.0.code', 'RECEIPT');

        $lines = (array) $month->json('lines');
        $this->assertSame('E', $lines[0]['type'] ?? null);
        $this->assertContains('⚠ Belegnummer fehlt.', $lines[0]['warnings'] ?? []);
        $checks = array_values(array_filter(
            $lines[0]['checks'] ?? [],
            static fn (array $check): bool => $check['code'] === 'RECEIPT',
        ));
        $this->assertFalse($checks[0]['ok'] ?? true);

        $response = $this->close($token)
            ->assertUnprocessable()
            ->assertJsonPath('blocked', 'checks')
            ->assertJsonPath('failed_checks.0.code', 'RECEIPT');
        $this->assertStringContainsString('noch nicht abschließbar', (string) $response->json('message'));
        $this->assertStringContainsString('Offene Prüfungen', (string) $response->json('error'));
        $this->assertDatabaseCount('ea_monthly_reports', 0);
    }

    public function test_all_failed_checks_are_reported_together(): void
    {
        $this->entry(['receipt_no' => null, 'description' => '']);
        $this->signedMonthlyPdf(2026, 5);
        $token = $this->tokenFor();

        $response = $this->close($token);

        $response->assertUnprocessable()->assertJsonPath('blocked', 'checks');

        $codes = array_column((array) $response->json('failed_checks'), 'code');
        $this->assertContains('RECEIPT', $codes);
        $this->assertContains('DESCRIPTION', $codes);
        $this->assertSame(count($codes), $response->json('count'));
    }

    /** D-118: der SV-Hinweis blockiert in Q2 nur, wenn die Zahlung fehlt. */
    public function test_the_missing_quarterly_sv_booking_blocks_the_june_close_until_it_exists(): void
    {
        $this->signedMonthlyPdf(2026, 6);
        $token = $this->tokenFor();

        $this->close($token, 2026, 6)
            ->assertUnprocessable()
            ->assertJsonPath('blocked', 'checks')
            ->assertJsonPath('failed_checks.0.code', 'SV-9225');

        $this->assertDatabaseCount('ea_monthly_reports', 0);

        $this->entry([
            'month' => 6,
            'kind_type' => 'SV-Beiträge',
            'category' => 'SV-Beiträge',
            'e1a_code' => '9225',
            'amount_cents' => 3885,
            'business_amount_cents' => 3885,
            'description' => 'Q2-SV-Zahlung',
            'receipt_no' => 'SV-Q2-2026',
        ]);
        $this->document('SV-Q2-2026', 2026, 6);

        $this->close($token, 2026, 6)
            ->assertOk()
            ->assertJsonPath('report.status', 'closed');
    }

    /** Info-Checks (VAT, CODE) sind ok:true und blockieren nicht. */
    public function test_informational_checks_do_not_block_the_close(): void
    {
        $this->entry([
            'receipt_no' => 'R-VAT',
            'vat_kind' => 'IG-Erwerb 20 %',
        ]);
        $this->document('R-VAT');
        $this->signedMonthlyPdf(2026, 5);

        $this->close($this->tokenFor())
            ->assertOk()
            ->assertJsonPath('report.status', 'closed');
    }

    public function test_the_month_view_lists_the_failed_check_as_a_close_blocker(): void
    {
        $this->entry(['receipt_no' => null, 'description' => 'Ohne Belegnummer']);
        $this->signedMonthlyPdf(2026, 5);
        $token = $this->tokenFor();

        $response = $this->month($token)->assertOk();

        $response->assertJsonPath('close.allowed', false);
        $response->assertJsonPath('close.blockers.0.code', 'RECEIPT');
        $this->assertStringContainsString(
            'Offene Prüfung RECEIPT',
            (string) $response->json('close.blockers.0.message'),
        );
    }

    /**
     * Altbestand: ein `closed` mit offenem Check wird nicht als vollständig
     * bestätigt; der Replay bleibt 422, der Status unverändert.
     */
    public function test_a_closed_month_with_a_failing_check_is_not_confirmed(): void
    {
        $this->entry(['receipt_no' => null]);
        $this->signedMonthlyPdf(2026, 5);

        $report = EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'status' => 'closed',
            'closed_at' => now()->subDay(),
        ]);

        $this->close($this->tokenFor())
            ->assertUnprocessable()
            ->assertJsonPath('blocked', 'checks');

        $this->assertSame('closed', $report->refresh()->status);
    }
}
