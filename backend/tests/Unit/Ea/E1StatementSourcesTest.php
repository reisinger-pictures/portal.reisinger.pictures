<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Ea\Domain\E1Statement;
use PHPUnit\Framework\TestCase;

/** D-91/#63: Jahresaggregation über A, WEB, AV und FR (EUE-045/099/100). */
class E1StatementSourcesTest extends TestCase
{
    public function test_annual_distributes_the_four_sources_by_prefix_and_keeps_residuals(): void
    {
        $result = E1Statement::annual([
            'A' => [
                ['kind' => 'income', 'code' => '9040', 'business_amount_cents' => 100000],
                ['kind' => 'income', 'code' => '9050', 'business_amount_cents' => 20000],
                ['kind' => 'income', 'code' => 'E1B 9460', 'business_amount_cents' => 50000],
                ['kind' => 'expense', 'code' => '9100', 'business_amount_cents' => 10000],
                ['kind' => 'expense', 'code' => '9100 - Waren', 'business_amount_cents' => 5000],
                ['kind' => 'expense', 'code' => '9160', 'business_amount_cents' => 2000],
                ['kind' => 'expense', 'code' => '9230', 'business_amount_cents' => 3000],
                ['kind' => 'expense', 'code' => 'E1B 9530', 'business_amount_cents' => 7000],
            ],
            // EUE-045: nur ein WE-Beleg bildet einen betrieblichen Betrag.
            'WEB' => [
                ['kind' => 'expense', 'code' => '9100 - Waren', 'receipt_no' => 'WE-2026-001', 'business_amount_cents' => 4000],
            ],
            'AV' => [
                ['kind' => 'expense', 'code' => '9130', 'business_amount_cents' => 6000],
                ['kind' => 'expense', 'code' => '9134', 'business_amount_cents' => 1500],
                ['kind' => 'expense', 'code' => 'E1B 9500', 'business_amount_cents' => 2500],
            ],
            'FR' => [
                ['kind' => 'expense', 'code' => '9160', 'business_amount_cents' => 3000],
            ],
        ], 2026);

        $this->assertSame(100000, $result['income']['9040']);
        $this->assertSame(20000, $result['income']['9050']);
        $this->assertSame(0, $result['income']['9060']);
        $this->assertSame(19000, $result['expense']['9100']);
        $this->assertSame(6000, $result['expense']['9130']);
        $this->assertSame(1500, $result['expense']['9134']);
        $this->assertSame(0, $result['expense']['9135']);
        $this->assertSame(5000, $result['expense']['9160']);
        $this->assertSame(3000, $result['expense']['9230']);
        $this->assertSame(120000, $result['income_cents']);
        $this->assertSame(34500, $result['expense_cents']);
        $this->assertSame(85500, $result['profit_cents']);

        $this->assertSame(50000, $result['e1b']['9460']);
        $this->assertSame(2500, $result['e1b']['9500']);
        $this->assertSame(7000, $result['e1b']['9530']);
        $this->assertSame(0, $result['e1b']['E15']);
        $this->assertSame(40500, $result['e1b']['E18']);
    }

    public function test_web_rows_without_the_we_prefix_are_documentation_only(): void
    {
        $result = E1Statement::annual([
            'A' => [
                // Die gebuchte Ausgabe zum Beleg RE-9.
                ['kind' => 'expense', 'code' => '9100', 'receipt_no' => 'RE-9', 'business_amount_cents' => 5000],
            ],
            'WEB' => [
                // Dieselbe Belegnummer als WEB-Dokumentation: kein zweiter 9100-Beitrag.
                ['kind' => 'expense', 'code' => '9100', 'receipt_no' => 'RE-9', 'business_amount_cents' => 5000],
                // Der Präfixvergleich ist case-insensitiv (ODS `COUNTIF(E3;"WE*")`).
                ['kind' => 'expense', 'code' => '9100', 'receipt_no' => 'we-2026-2', 'business_amount_cents' => 2000],
                // Ohne Belegnummer und ohne ganzzahligen Betrag: reine Dokumentation.
                ['kind' => 'expense', 'code' => '9100', 'business_amount_cents' => null],
            ],
        ], 2026);

        $this->assertSame(7000, $result['expense']['9100']);
        $this->assertSame(7000, $result['expense_cents']);
        $this->assertSame(0, $result['income_cents']);
        $this->assertSame(-7000, $result['profit_cents']);
        $this->assertSame(0, $result['expense']['9230']);
        $this->assertSame(2000, $result['sources']['WEB']['expense_cents']);
    }

    /** EUE-100: AV-Werbungskosten 9500/9135, 9530 als Rest, E15 bleibt Rest. */
    public function test_e1b_rental_codes_from_the_asset_register_stay_in_e1b(): void
    {
        $result = E1Statement::annual([
            'A' => [
                ['kind' => 'income', 'code' => 'E1B 9460', 'business_amount_cents' => 50000],
                ['kind' => 'expense', 'code' => 'E1B 9510', 'business_amount_cents' => 1200],
                ['kind' => 'expense', 'code' => 'E1B 9530', 'business_amount_cents' => 7000],
                // Nicht in E1B!C10:C15 geführt: landet als Rest in E15.
                ['kind' => 'expense', 'code' => 'E1B 9599', 'business_amount_cents' => 400],
            ],
            'AV' => [
                ['kind' => 'expense', 'code' => 'E1B 9500', 'business_amount_cents' => 2500],
                ['kind' => 'expense', 'code' => 'E1B 9135', 'business_amount_cents' => 1800],
                ['kind' => 'expense', 'code' => 'E1B 9530', 'business_amount_cents' => 900],
                // Ohne Präfix bleibt 9500 eindeutig E1B; 9135 wäre dagegen AfA.
                ['kind' => 'expense', 'code' => '9500', 'business_amount_cents' => 100],
            ],
        ], 2026);

        $this->assertSame(50000, $result['e1b']['9460']);
        $this->assertSame(2600, $result['e1b']['9500']);
        $this->assertSame(1800, $result['e1b']['9135']);
        $this->assertSame(1200, $result['e1b']['9510']);
        $this->assertSame(7900, $result['e1b']['9530']);
        $this->assertSame(400, $result['e1b']['E15']);
        $this->assertSame(36100, $result['e1b']['E18']);

        // Die AV-E1B-Zeilen bleiben aus dem Betriebsergebnis heraus.
        $this->assertSame(0, $result['expense_cents']);
        $this->assertSame(0, $result['profit_cents']);
        $this->assertArrayNotHasKey('9500', $result['expense']);
        $this->assertArrayNotHasKey('9530', $result['expense']);
    }

    public function test_9135_needs_the_e1b_prefix_to_leave_the_business_statement(): void
    {
        $result = E1Statement::annual([
            'AV' => [
                ['kind' => 'expense', 'code' => '9135', 'business_amount_cents' => 1500],
                ['kind' => 'expense', 'code' => 'E1B 9135', 'business_amount_cents' => 800],
            ],
        ], 2026);

        $this->assertSame(1500, $result['expense']['9135']);
        $this->assertSame(800, $result['e1b']['9135']);
    }

    public function test_annual_is_all_zero_without_bookings_and_keeps_existing_by_code_behaviour(): void
    {
        $result = E1Statement::annual([], 2026);

        $this->assertSame(0, $result['income']['9040']);
        $this->assertSame(0, $result['expense']['9230']);
        $this->assertSame(0, $result['profit_cents']);
        $this->assertSame(0, $result['e1b']['E18']);

        $entries = [
            ['kind' => 'income', 'code' => '9040', 'amount_cents' => 100],
            ['kind' => 'expense', 'code' => 'E1B 9530', 'amount_cents' => 20],
        ];

        $this->assertSame(
            ['E1A' => ['9040' => 100], 'E1B' => ['9530' => 20]],
            E1Statement::byCode($entries, 2026),
        );
    }
}
