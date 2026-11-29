<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaWarehouseEntry;
use App\Services\SettingResolver;
use App\Support\BrandRegistry;
use Illuminate\Testing\TestResponse;

/**
 * #124/D-117 — der WEB-Check einer 9100-Buchung ist datengetrieben: er gleicht
 * die Belegnummer gegen die echten Wareneingänge desselben Monats ab und
 * entfällt im FSVG-Modus. Der Abschluss blockiert nur über den Check-Gate
 * (D-118), nicht über einen Dialog im Buchungsformular.
 */
class EaMonthWebCheckApiTest extends EaBookkeepingTestCase
{
    private function entry(array $overrides = []): EaEntry
    {
        return EaEntry::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 5,
            'direction' => 'expense',
            'kind_type' => 'Wareneinkäufe',
            'category' => 'Wareneinkäufe',
            'e1a_code' => '9100',
            'business_share' => 100,
            'amount_cents' => 5000,
            'business_amount_cents' => 5000,
            'description' => 'Druckpapier',
            'receipt_no' => 'WE-9100',
        ], $overrides));
    }

    private function warehouse(?string $receiptNo, int $month = 5): EaWarehouseEntry
    {
        return EaWarehouseEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => $month,
            'day' => 5,
            'description' => 'Wareneingang Druckpapier',
            'supplier' => 'Papier Großhandel',
            'expense_kind' => 'Material',
            'business_share' => 100,
            'amount_cents' => 5000,
            'receipt_no' => $receiptNo,
        ]);
    }

    private function document(string $receiptNo): EaDocument
    {
        return EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => $receiptNo,
            'original_name' => $receiptNo.'.pdf',
            'storage_path' => 'ea/test/'.$receiptNo.'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'web-'.$receiptNo),
            'status' => 'uploaded',
        ]);
    }

    private function close(string $token): TestResponse
    {
        return $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/close', ['year' => 2026, 'month' => 5]);
    }

    /** @return array<string, mixed> */
    private function monthBody(string $token, int $month): array
    {
        return $this->withHeaders($this->bearer($token))
            ->getJson(sprintf('/api/management/ea/month?year=2026&month=%d', $month))
            ->assertOk()
            ->json();
    }

    private function webCheck(?array $body): ?array
    {
        foreach ($body['lines'] ?? [] as $line) {
            foreach ($line['checks'] ?? [] as $check) {
                if (($check['code'] ?? null) === 'WEB') {
                    return $check;
                }
            }
        }

        return null;
    }

    public function test_a_9100_entry_without_a_matching_warehouse_row_fails_the_web_check(): void
    {
        $this->entry();
        // Ein Wareneingang mit anderer Belegnummer zählt nicht.
        $this->warehouse('WE-OTHER');
        $this->signedMonthlyPdf(2026, 5);
        $token = $this->tokenFor();

        $check = $this->webCheck(
            $this->withHeaders($this->bearer($token))
                ->getJson('/api/management/ea/month?year=2026&month=5')
                ->assertOk()
                ->json(),
        );

        $this->assertNotNull($check);
        $this->assertFalse($check['ok']);
        $this->assertStringContainsString('Wareneingang ohne zugeordneten Lieferschein', $check['message']);

        // D-118: der offene WEB-Posten blockiert den Abschluss.
        $response = $this->close($token)->assertUnprocessable()->assertJsonPath('blocked', 'checks');
        $codes = array_column((array) $response->json('failed_checks'), 'code');
        $this->assertContains('WEB', $codes);
    }

    /**
     * Legacy-Kennzahlen mit dem Präfix 9100 lösen denselben WEB-Check aus;
     * ohne passenden Wareneingang blockiert der offene Check den Abschluss.
     */
    public function test_a_legacy_9100_code_without_a_matching_warehouse_row_blocks_the_close(): void
    {
        // Legacy-Codes passen nicht in `e1a_code` (8 Zeichen); das Präfix
        // mit Leerzeichen und Suffix ist hier die gespeicherte Kurzform.
        $this->entry(['e1a_code' => '9100 - A', 'receipt_no' => 'WE-LEGACY']);
        $this->warehouse('WE-OTHER');
        $this->signedMonthlyPdf(2026, 5);
        $token = $this->tokenFor();

        $body = $this->monthBody($token, 5);
        $check = $this->webCheck($body);

        $this->assertNotNull($check);
        $this->assertFalse($check['ok']);

        $warnings = [];
        foreach ($body['lines'] as $line) {
            $warnings = array_merge($warnings, $line['warnings'] ?? []);
        }
        $this->assertContains('⚠ Wareneingang ohne zugeordneten Lieferschein.', $warnings);

        $response = $this->close($token)->assertUnprocessable()->assertJsonPath('blocked', 'checks');
        $this->assertContains('WEB', array_column((array) $response->json('failed_checks'), 'code'));
        $this->assertStringContainsString('noch nicht abschließbar', (string) $response->json('message'));
        $this->assertStringContainsString('Offene Prüfungen', (string) $response->json('error'));
        $this->assertDatabaseCount('ea_monthly_reports', 0);
    }

    public function test_a_matching_warehouse_receipt_turns_the_web_check_green(): void
    {
        $this->entry(['receipt_no' => 'WE-9100']);
        $this->warehouse('WE-9100');
        $this->document('WE-9100');
        $this->signedMonthlyPdf(2026, 5);
        $token = $this->tokenFor();

        $check = $this->webCheck(
            $this->withHeaders($this->bearer($token))
                ->getJson('/api/management/ea/month?year=2026&month=5')
                ->assertOk()
                ->json(),
        );

        $this->assertNotNull($check);
        $this->assertTrue($check['ok']);

        $this->close($token)
            ->assertOk()
            ->assertJsonPath('report.status', 'closed');
    }

    public function test_a_warehouse_row_of_another_month_does_not_satisfy_the_check(): void
    {
        $this->entry(['receipt_no' => 'WE-LATE']);
        $this->warehouse('WE-LATE', 6);
        $this->signedMonthlyPdf(2026, 5);

        $check = $this->webCheck($this->monthBody($this->tokenFor(), 5));

        $this->assertNotNull($check);
        $this->assertFalse($check['ok']);
    }

    /**
     * D-117: die Zuordnung ist monatsgenau und ohne Automatismus — derselbe
     * Beleg zählt nur im Monat der Wareneingangszeile. Der Mai bleibt rot, der
     * Juni wird grün, sobald die 9100-Buchung dort steht.
     */
    public function test_the_same_receipt_turns_the_check_green_in_the_month_of_the_warehouse_row(): void
    {
        $token = $this->tokenFor();
        $this->entry();
        $this->warehouse('WE-9100', 6);
        $this->entry(['month' => 6]);

        $may = $this->webCheck($this->monthBody($token, 5));
        $june = $this->webCheck($this->monthBody($token, 6));

        $this->assertNotNull($may);
        $this->assertFalse($may['ok']);
        $this->assertNotNull($june);
        $this->assertTrue($june['ok']);
        $this->assertStringContainsString('passendem Lieferschein', $june['message']);
    }

    public function test_the_fsvg_mode_drops_the_web_check(): void
    {
        app(SettingResolver::class)->set('ea_sv_mode', 'fsvg');
        $this->entry();
        $this->document('WE-9100');
        $this->signedMonthlyPdf(2026, 5);
        $token = $this->tokenFor();

        $body = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk()
            ->json();

        $this->assertNull($this->webCheck($body));

        // Ohne WEB-Check bleibt der Abschluss möglich (die übrigen Checks sind grün).
        $this->close($token)
            ->assertOk()
            ->assertJsonPath('report.status', 'closed');
    }

    public function test_the_month_pdf_and_correction_pdf_use_the_same_check_source(): void
    {
        $this->entry();
        $this->warehouse('WE-9100');
        $this->document('WE-9100');
        $this->signedMonthlyPdf(2026, 5);
        $token = $this->tokenFor();

        // Beide PDF-Pfade bauen denselben MonthStatement; ein Absturz oder
        // abweichender Kontext würde die Prüfquelle entkoppeln.
        $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/pdf/month?year=2026&month=5')
            ->assertOk()
            ->assertHeader('content-type', 'application/pdf');

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/corrections', [
                'kind' => 'monthly',
                'year' => 2026,
                'month' => 5,
            ])
            ->assertCreated();
    }
}
