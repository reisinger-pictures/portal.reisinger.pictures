<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Models\EaTravelTrip;
use App\Services\Ea\EaMonthCloseResult;
use App\Support\BrandRegistry;
use Illuminate\Testing\TestResponse;

/**
 * #129/#132 — der Monatsabschluss verlangt dieselbe Beleglage wie die
 * Signatur; Reisen zählen dabei wie Journal- und Wareneingangszeilen.
 *
 * Ein unvollständiger Monat wird nicht gesperrt: die 422 kommt vor dem
 * Statuswechsel, der Monat bleibt offen und ein Replay eines bereits
 * geschlossenen Monats bleibt ein No-Op ohne zweiten Audit.
 */
class EaMonthCloseCompletenessApiTest extends EaBookkeepingTestCase
{
    private function entry(string $receiptNo = 'R-1', ?string $brand = null, int $year = 2026, int $month = 5): EaEntry
    {
        return EaEntry::create([
            'brand' => $brand ?? BrandRegistry::currentId(),
            'year' => $year,
            'month' => $month,
            'day' => 4,
            'direction' => 'expense',
            'kind_type' => 'Material',
            'category' => 'Material',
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
        int $year = 2026,
        int $month = 5,
    ): EaDocument {
        $brand ??= BrandRegistry::currentId();

        return EaDocument::create([
            'brand' => $brand,
            'year' => $year,
            'month' => $month,
            'receipt_no' => $receiptNo,
            'original_name' => $receiptNo.'.pdf',
            'storage_path' => 'ea/'.$brand.'/'.$receiptNo.'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => str_pad($receiptNo, 64, '0'),
            'status' => 'uploaded',
        ]);
    }

    private function trip(
        string $receiptNo,
        ?string $brand = null,
        int $year = 2026,
        int $month = 5,
    ): EaTravelTrip {
        return EaTravelTrip::create([
            'brand' => $brand ?? BrandRegistry::currentId(),
            'year' => $year,
            'month' => $month,
            'receipt_no' => $receiptNo,
            'vehicle' => 'Privatauto',
            'kilometres' => 120,
            'passengers' => 0,
            'country' => 'Österreich',
            'days' => 2,
            'meals' => 1,
            'with_receipts' => true,
            'business_share' => 80,
            'kilometre_cents' => 100,
            'day_cents' => 50,
            'night_cents' => 20,
            'total_cents' => 170,
            'business_cents' => 136,
        ]);
    }

    private function month(string $token, int $year = 2026, int $month = 5): TestResponse
    {
        return $this->withHeaders($this->bearer($token))
            ->getJson(sprintf('/api/management/ea/month?year=%d&month=%d', $year, $month));
    }

    private function close(string $token, int $year = 2026, int $month = 5): TestResponse
    {
        // D-124: ohne signierte Monatsfassung ist `closed` nicht
        // beanspruchbar; diese Tests prüfen die Beleglage hinter dieser
        // Vorbedingung.
        $this->signedMonthlyPdf($year, $month);

        return $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/close', ['year' => $year, 'month' => $month]);
    }

    public function test_closing_an_incomplete_month_is_blocked_before_the_status_change(): void
    {
        $this->entry('R-1');
        $token = $this->tokenFor();

        $response = $this->close($token);

        $response->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['R-1'])
            ->assertJsonPath('count', 1);

        $this->assertNotEmpty($response->json('error'));
        $this->assertStringContainsString('unvollständig', (string) $response->json('message'));
        $this->assertStringContainsString('1 Beleg', (string) $response->json('message'));

        // Kein Statuswechsel, kein Audit: der Monat bleibt abschließbar,
        // sobald die Belege nachgereicht sind.
        $this->assertDatabaseCount('ea_monthly_reports', 0);
        $this->assertSame(0, EaAuditLog::where('action', 'month_closed')->count());
    }

    /**
     * #447: die Bereitschaft der Monatsansicht nennt fehlende Belege als
     * Blocker — mit derselben deutschen Meldung, mit der der Schreibpfad den
     * Abschluss ablehnt — statt den Monat als abschließbar zu zeigen.
     */
    public function test_the_month_view_blocks_the_close_readiness_when_receipts_are_missing(): void
    {
        $this->entry('R-1');
        $token = $this->tokenFor();
        $this->signedMonthlyPdf(2026, 5);

        $month = $this->month($token)->assertOk();
        $month->assertJsonPath('close.allowed', false);

        $blockers = (array) $month->json('close.blockers');
        $codes = array_column($blockers, 'code');
        $this->assertContains(EaMonthCloseResult::BLOCK_MISSING_RECEIPTS, $codes);

        $missing = array_values(array_filter(
            $blockers,
            static fn (array $blocker): bool => $blocker['code'] === EaMonthCloseResult::BLOCK_MISSING_RECEIPTS,
        ));
        $this->assertStringContainsString('unvollständig', (string) ($missing[0]['message'] ?? ''));
        $this->assertStringContainsString('1 Beleg(e) fehlen', (string) ($missing[0]['message'] ?? ''));

        // Der Schreibpfad lehnt denselben Monat weiterhin mit 422 ab.
        $this->close($token)
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['R-1']);
    }

    public function test_the_month_view_allows_the_close_when_every_entry_has_a_document(): void
    {
        $this->entry('R-2');
        $this->document('R-2');
        $token = $this->tokenFor();
        $this->signedMonthlyPdf(2026, 5);

        $this->month($token)->assertOk()
            ->assertJsonPath('close.allowed', true)
            ->assertJsonPath('close.blockers', []);
    }

    public function test_closing_is_allowed_when_every_entry_has_a_document(): void
    {
        $this->entry('R-2');
        $this->document('R-2');
        $token = $this->tokenFor();

        $response = $this->close($token)
            ->assertOk()
            ->assertJsonPath('report.status', 'closed');

        $this->assertNotNull($response->json('report.closed_at'));
        $this->assertDatabaseHas('ea_monthly_reports', [
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'status' => 'closed',
        ]);
        $this->assertNotNull(EaMonthlyReport::forCurrentBrand()->firstOrFail()->closed_at);
        $this->assertSame(1, EaAuditLog::where('action', 'month_closed')->count());
    }

    public function test_system_bookings_stay_exempt_from_the_receipt_gate(): void
    {
        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 31,
            'direction' => 'expense',
            'kind_type' => 'AfA',
            'category' => 'AfA',
            'business_share' => 100,
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'description' => 'AfA Mai',
            'receipt_no' => 'AV-1-2026',
        ]);
        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 31,
            'direction' => 'expense',
            'kind_type' => 'Entnahme',
            'category' => 'Entnahme',
            'business_share' => 100,
            'amount_cents' => 500,
            'business_amount_cents' => 500,
            'description' => 'Gruppen-Entnahme',
            'receipt_no' => 'GR-1',
        ]);

        $this->close($this->tokenFor())->assertOk()->assertJsonPath('report.status', 'closed');
    }

    public function test_a_travel_without_a_document_blocks_the_close(): void
    {
        $this->trip('TRIP-1');
        $token = $this->tokenFor();

        $this->close($token)
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['TRIP-1'])
            ->assertJsonPath('count', 1);

        $this->assertDatabaseCount('ea_monthly_reports', 0);
    }

    public function test_a_travel_with_a_document_in_the_same_month_allows_the_close(): void
    {
        $this->trip('TRIP-2');
        $this->document('TRIP-2');

        $this->close($this->tokenFor())
            ->assertOk()
            ->assertJsonPath('report.status', 'closed');
    }

    public function test_a_travel_document_from_another_month_does_not_cover_the_travel(): void
    {
        // Juli statt Juni: im Juni blockiert zusätzlich die SV-9225-Prüfung
        // (D-118), hier ist allein die Belegzuordnung das Thema.
        $this->trip('TRIP-6', year: 2026, month: 7);
        $this->document('TRIP-6', year: 2026, month: 5);

        $this->close($this->tokenFor(), month: 7)
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['TRIP-6'])
            ->assertJsonPath('count', 1);
    }

    public function test_a_travel_of_another_brand_does_not_block_the_close(): void
    {
        $this->trip('TRIP-FREMD', brand: self::OTHER_BRAND);

        $this->close($this->tokenFor())
            ->assertOk()
            ->assertJsonPath('report.status', 'closed');
    }

    public function test_missing_receipts_are_reported_once_and_sorted(): void
    {
        $this->entry('R-9');
        $this->trip('R-2');

        $this->close($this->tokenFor())
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['R-2', 'R-9'])
            ->assertJsonPath('count', 2);
    }

    /**
     * Der Idempotenz-Early-Return steht vor der Vollständigkeitsprüfung: ein
     * bereits geschlossener Monat bleibt auch dann 200, wenn danach eine
     * unvollständige Buchung entstanden ist — und erzeugt keinen zweiten Audit.
     */
    public function test_replaying_a_closed_month_stays_a_no_op(): void
    {
        $token = $this->tokenFor();

        $first = $this->close($token, month: 7)->assertOk();

        // Direkt am Guard vorbei, um den Zustand „geschlossen und unvollständig"
        // herzustellen.
        $this->entry('NACH-ABSCHLUSS', year: 2026, month: 7);

        $replay = $this->close($token, month: 7)
            ->assertOk()
            ->assertJsonPath('report.status', 'closed');

        $this->assertSame($first->json('report.closed_at'), $replay->json('report.closed_at'));
        $this->assertSame(1, EaAuditLog::where('action', 'month_closed')->count());
    }

    /**
     * D-136: es gibt keinen Wiederöffnungs-Endpunkt mehr. Ein blockierter
     * Abschluss hinterlässt keinen Bericht und keinen Reopen-Audit.
     */
    public function test_a_blocked_close_has_no_reopen_endpoint(): void
    {
        $this->entry('R-BLOCK');
        $token = $this->tokenFor();

        $this->close($token)->assertUnprocessable();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/reopen', ['year' => 2026, 'month' => 5])
            ->assertNotFound();

        $this->assertSame(0, EaAuditLog::where('action', 'month_reopened')->count());
        $this->assertSame(0, EaMonthlyReport::forCurrentBrand()->count());
    }
}
