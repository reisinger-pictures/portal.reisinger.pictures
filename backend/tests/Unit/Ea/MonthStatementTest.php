<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Ea\Domain\MonthStatement;
use InvalidArgumentException;
use PHPUnit\Framework\TestCase;

/** EAR · Monatsansicht (EUE-116, EUE-117, EUE-118, EUE-124, EUE-129). */
class MonthStatementTest extends TestCase
{
    /** @return list<array<string, mixed>> */
    private function entries(): array
    {
        return [
            ['kind' => 'income', 'code' => '9040', 'description' => 'Honorar', 'day' => 5, 'amount_cents' => 200000, 'month' => 5],
            ['kind' => 'expense', 'code' => '9100', 'description' => 'Ware A', 'day' => 6, 'amount_cents' => 1000, 'month' => 5],
            ['kind' => 'income', 'code' => 'E1B 9460', 'description' => 'Miete', 'day' => 7, 'amount_cents' => 70000, 'month' => 5],
        ];
    }

    /** @return list<array<string, mixed>> */
    private function travels(): array
    {
        return [
            [
                'month' => 5, 'receipt_no' => 'TRIP-1', 'purpose' => 'Geschäftlich',
                'business_cents' => 4200, 'total_cents' => 5000,
                'note' => 'Kundentermin Wien', 'country' => 'Österreich',
            ],
            [
                'month' => 5, 'receipt_no' => 'TRIP-2', 'purpose' => 'Privat',
                // Ein Altwert darf die private Reise nicht abziehbar machen.
                'business_cents' => 9999, 'total_cents' => 1200,
                'note' => 'Private Fahrt', 'country' => 'Österreich',
            ],
            [
                'month' => 6, 'receipt_no' => 'TRIP-6', 'purpose' => 'Geschäftlich',
                'business_cents' => 777, 'total_cents' => 777, 'country' => 'Österreich',
            ],
        ];
    }

    /** EUE-116/118 — Zeilen E/A/WEB/FR und die fünf Summen. */
    public function test_lines_and_totals(): void
    {
        $view = MonthStatement::build(
            2026,
            5,
            $this->entries(),
            [['description' => 'Ware A', 'amount_cents' => 1000, 'receipt_no' => 'WE-1']],
            [['project' => 'P1', 'hours_minutes' => 180, 'month' => 5]],
        );

        $this->assertSame(['E', 'E', 'A', 'WEB', 'FR'], array_column($view['lines'], 'type'));
        $this->assertSame(200000, $view['totals']['income_cents']);
        $this->assertSame(1000, $view['totals']['expense_cents']);
        $this->assertSame(1000, $view['totals']['warehouse_cents']);
        $this->assertSame(180, $view['totals']['hours_minutes']);
        $this->assertIsInt($view['totals']['vat_cents']);
        // EUE-124: alle acht USt-Kennzahlen werden durchgereicht, nicht nur die Zahllast.
        $this->assertSame(
            ['000', '016', '057', '070', '072', '073', '008', 125],
            array_keys($view['vat']['kennzahlen']),
        );
        $this->assertArrayHasKey('zahllast_cents', $view['vat']);
        $this->assertSame(
            '💡 Rechenaufwendige Kalkulation: Bitte nach Verwendung wieder auf OFF setzten!',
            $view['hint'],
        );
    }

    /** EUE-129 — alle vier Vollständigkeitsprüfungen sind grün. */
    public function test_reconciliation_checks(): void
    {
        $view = MonthStatement::build(
            2026,
            5,
            $this->entries(),
            [['description' => 'Ware A', 'amount_cents' => 1000]],
            [],
        );

        $this->assertSame(['BE-ART', 'BA-ART', 'ZA', 'E1A-E1B'], array_column($view['checks'], 'code'));

        foreach ($view['checks'] as $check) {
            $this->assertTrue($check['ok'], $check['code'].': '.$check['message']);
            $this->assertStringContainsString('💡', $check['hint']);
            $this->assertStringNotContainsString(' ct', $check['message']);
        }

        $checks = array_column($view['checks'], null, 'code');
        $this->assertStringContainsString('stimmt überein (2.000,00 €).', $checks['BE-ART']['message']);
        $this->assertStringContainsString(
            'E1B 700,00 €, Wareneingang 0,00 €, Stunden 0 Minuten.',
            $checks['E1A-E1B']['message'],
        );
    }

    /** EUE-014 … EUE-022 und EUE-094/098 — SV-Werte und ESt-Schätzung. */
    public function test_social_insurance_and_income_tax_estimate(): void
    {
        $view = MonthStatement::build(2026, 5, [
            ['kind' => 'income', 'code' => '9040', 'description' => 'Honorar', 'amount_cents' => 2000000, 'month' => 5],
        ]);

        $this->assertSame(808500, $view['social_insurance']['amounts_cents']['max_bgl']);
        $this->assertSame(680, $view['social_insurance']['rates_per_10000']['kv_satz']);
        $this->assertSame(2000000, $view['income_tax']['profit_cents']);
        $this->assertSame(300000, $view['income_tax']['basic_allowance_cents']);
        // (2.000.000 − 300.000 − 1.353.900) × 20 % = 69.220 ct.
        $this->assertSame(69220, $view['income_tax']['tax_cents']);
    }

    /** EUE-124 — Berichts- und Signatur-Platzhalter. */
    public function test_report_and_signature_placeholders(): void
    {
        $view = MonthStatement::build(2026, 5, [], [], [], [
            'report_status' => 'closed',
            'closed_at' => '2026-05-31T10:00:00+02:00',
            'signature_status' => 'signed',
            'signature_provider' => 'Trust/Test',
        ]);

        $this->assertSame(['status' => 'closed', 'closed_at' => '2026-05-31T10:00:00+02:00'], $view['report']);
        $this->assertSame([
            'status' => 'signed',
            'provider' => 'Trust/Test',
            'is_test' => true,
        ], $view['signature']);
    }

    /** #132 — Reisen erscheinen als FR-Zeilen und zählen nur betrieblich. */
    public function test_travel_lines_use_only_the_business_amount(): void
    {
        $view = MonthStatement::build(2026, 5, [], [], [], [], $this->travels());

        $travelLines = array_values(array_filter(
            $view['lines'],
            static fn (array $line): bool => $line['type'] === 'FR',
        ));

        // Der Monatsfilter lässt die Juni-Reise weg.
        $this->assertCount(2, $travelLines);
        $this->assertSame(['TRIP-1', 'TRIP-2'], array_column($travelLines, 'receipt_no'));

        $this->assertSame(5000, $travelLines[0]['amount_cents']);
        $this->assertSame(4200, $travelLines[0]['business_amount_cents']);
        $this->assertSame('Kundentermin Wien', $travelLines[0]['description']);

        // EUE-073: eine private Reise trägt 0, auch wenn ein Altwert gesetzt ist.
        $this->assertSame(1200, $travelLines[1]['amount_cents']);
        $this->assertSame(0, $travelLines[1]['business_amount_cents']);

        $this->assertSame(4200, $view['totals']['travel_cents']);
        $this->assertIsInt($view['totals']['travel_cents']);
    }

    /**
     * #137 — Gewinn aus allen Excel-Quellen: A, WEB (nur WE), FR, AV und
     * Erwerbsteuer. Eine verknüpfte AfA-Buchung zählt genau einmal, eine
     * manuelle AV-Buchung bleibt in ihrem Monat.
     */
    public function test_profit_uses_every_expense_source_without_double_counting(): void
    {
        $view = MonthStatement::build(
            2026,
            5,
            [
                ['id' => 1, 'kind' => 'income', 'code' => '9040', 'description' => 'Honorar', 'amount_cents' => 50000, 'month' => 5],
                ['id' => 2, 'kind' => 'expense', 'code' => '9230', 'description' => 'Software', 'amount_cents' => 2000, 'month' => 5],
                ['id' => 3, 'kind' => 'expense', 'code' => '9230', 'description' => 'IG Ware', 'amount_cents' => 10000, 'month' => 5, 'vat_kind' => 'IG-Erwerb 20 %'],
                // System-AfA: über die Jahreszeile (id 4) erfasst, nicht in A.
                ['id' => 4, 'kind' => 'expense', 'code' => '9130', 'description' => 'AfA Mai', 'amount_cents' => 1111, 'business_amount_cents' => 1111, 'month' => 5],
                // Manuelle AV-Buchung ohne verknüpfte Jahreszeile.
                ['id' => 5, 'kind' => 'expense', 'code' => '9134', 'description' => 'AfA manuell', 'amount_cents' => 500, 'business_amount_cents' => 500, 'month' => 5],
            ],
            [
                // Nur WE-Belege zählen betrieblich, mit ihrem Anteil.
                ['receipt_no' => 'WE-1', 'amount_cents' => 3000, 'business_share' => 50],
                // Reine Dokumentation einer A-Buchung.
                ['receipt_no' => 'R-1', 'amount_cents' => 999, 'business_share' => 100],
            ],
            [],
            [],
            [['month' => 5, 'receipt_no' => 'TRIP-1', 'purpose' => 'Geschäftlich', 'business_cents' => 4200, 'total_cents' => 5000]],
            [
                ['year' => 2026, 'ea_entry_id' => 4, 'scope' => 'business', 'method' => 'linear', 'business_use_cents' => 1111, 'asset' => ['purchase_date' => '2026-05-10']],
                // Vorjahres-Anschaffung: zählt nur im Jänner.
                ['year' => 2026, 'scope' => 'business', 'method' => 'linear', 'business_use_cents' => 2222, 'asset' => ['purchase_date' => '2025-03-01']],
                // Zeile eines anderen Jahres wird ignoriert.
                ['year' => 2025, 'scope' => 'business', 'method' => 'linear', 'business_use_cents' => 9999, 'asset' => ['purchase_date' => '2025-03-01']],
            ],
        );

        // A: Software 2000 + IG-Erwerb 10000; die beiden AV-Buchungen fehlen.
        $this->assertSame(12000, $view['totals']['expense_cents']);
        $this->assertSame(1500, $view['totals']['warehouse_cents']);
        $this->assertSame(4200, $view['totals']['travel_cents']);
        // AV: 1111 aus der Jahreszeile + 500 aus der manuellen Buchung.
        $this->assertSame(1611, $view['totals']['av_cents']);
        // 20 % auf 10000 ct IG-Bemessungsgrundlage.
        $this->assertSame(2000, $view['totals']['vat_acquisition_cents']);

        // 50000 − 12000 − 1500 − 4200 − 1611 − 2000.
        $this->assertSame(28689, $view['income_tax']['profit_cents']);
        $this->assertIsInt($view['totals']['av_cents']);
        $this->assertIsInt($view['totals']['vat_acquisition_cents']);

        // Die Zeilen bleiben vollständig; nur die Summen sind aufgeteilt.
        $aRows = array_values(array_filter(
            $view['lines'],
            static fn (array $line): bool => $line['type'] === 'A',
        ));
        $this->assertCount(4, $aRows);
    }

    /**
     * #253 — die KPI-Kachel „Ausgaben" zeigt den Journalbetrag (mit AfA),
     * während `expense_cents` die A-Summe ohne AV-Buchungen bleibt. Die
     * BA-ART-Prüfung muss denselben Journalbetrag verwenden.
     */
    public function test_journal_expense_total_is_exposed_next_to_the_a_sum(): void
    {
        $view = MonthStatement::build(
            2026,
            5,
            [
                ['id' => 1, 'kind' => 'expense', 'code' => '9230', 'description' => 'Software', 'amount_cents' => 2000, 'month' => 5],
                ['id' => 2, 'kind' => 'expense', 'code' => '9130', 'description' => 'AfA Mai', 'amount_cents' => 1500, 'month' => 5],
            ],
            [],
            [],
            [],
            [],
            [],
        );

        $this->assertSame(2000, $view['totals']['expense_cents']);
        $this->assertSame(3500, $view['totals']['journal_expense_cents']);
        $this->assertSame(1500, $view['totals']['av_cents']);

        $baCheck = array_values(array_filter(
            $view['checks'],
            static fn (array $check): bool => $check['code'] === 'BA-ART',
        ))[0];
        $this->assertStringContainsString('35,00 €', $baCheck['message']);
    }

    /** #137 — im Jänner zählen die AfA-Zeilen der Vorjahres-Anschaffungen. */
    public function test_january_includes_previous_year_asset_depreciation(): void
    {
        $view = MonthStatement::build(
            2026,
            1,
            [['kind' => 'income', 'code' => '9040', 'description' => 'Honorar', 'amount_cents' => 10000, 'month' => 1]],
            [],
            [],
            [],
            [],
            [
                ['year' => 2026, 'scope' => 'business', 'method' => 'linear', 'business_use_cents' => 6000, 'asset' => ['purchase_date' => '2025-07-01']],
                ['year' => 2026, 'scope' => 'business', 'method' => 'linear', 'business_use_cents' => 800, 'asset' => ['purchase_date' => '2026-01-15']],
                ['year' => 2026, 'scope' => 'business', 'method' => 'linear', 'business_use_cents' => 400, 'asset' => ['purchase_date' => '2026-02-15']],
                ['year' => 2026, 'scope' => 'nutzungseinlage', 'method' => 'linear', 'business_use_cents' => 999, 'asset' => ['purchase_date' => '2025-01-01']],
            ],
        );

        // 6000 Vorjahr + 800 Jänner-Anschaffung; Februar und privat zählen nicht.
        $this->assertSame(6800, $view['totals']['av_cents']);
        $this->assertSame(3200, $view['income_tax']['profit_cents']);
    }

    /** EUE-030 — der 50-%-Betriebsanteil landet als ganze Cent-Summe. */
    public function test_five_percent_business_share_is_applied(): void
    {
        $view = MonthStatement::build(2026, 5, [
            ['kind' => 'income', 'code' => '9040', 'amount_cents' => 1000, 'business_share' => 50, 'month' => 5],
        ]);

        $this->assertSame(500, $view['totals']['income_cents']);
        $this->assertSame(500, $view['lines'][0]['business_amount_cents']);
    }

    /** EUE-001 — ein Jahr unterhalb der Regeljahre und ein ungültiger Monat werden abgewiesen. */
    public function test_a_year_before_the_first_rule_year_and_an_invalid_month_are_rejected(): void
    {
        try {
            MonthStatement::build(2023, 5, []);
            $this->fail('Ein Jahr ohne Regelbasis wurde nicht abgewiesen.');
        } catch (InvalidArgumentException) {
            $this->assertTrue(true);
        }

        $this->expectException(InvalidArgumentException::class);
        MonthStatement::build(2026, 13, []);
    }

    /** Keine Float-Geldwerte oder -Minuten im Monatsblatt. */
    public function test_no_floats_in_view(): void
    {
        $view = MonthStatement::build(2026, 5, $this->entries());

        foreach ($view['totals'] as $value) {
            $this->assertIsInt($value);
        }

        foreach ($view['income_tax'] as $value) {
            $this->assertIsInt($value);
        }
    }
}
