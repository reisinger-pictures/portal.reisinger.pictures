<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaEntry;
use App\Models\EaHour;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Models\EaTravelTrip;
use App\Models\EaWarehouseEntry;
use App\Support\BrandRegistry;

class EaMonthApiTest extends EaBookkeepingTestCase
{
    public function test_month_requires_authentication(): void
    {
        $this->getJson('/api/management/ea/month?year=2026&month=5')->assertUnauthorized();
    }

    public function test_month_returns_the_contract_shape_and_cent_totals(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 5,
            'direction' => 'income', 'kind_type' => 'Dienstleistung', 'category' => 'Dienstleistung', 'business_share' => 100,
            'amount_cents' => 12000, 'business_amount_cents' => 12000,
        ]);
        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 6,
            'direction' => 'expense', 'kind_type' => 'Software', 'category' => 'Software', 'business_share' => 50,
            'amount_cents' => 4000, 'business_amount_cents' => 2000,
        ]);
        EaWarehouseEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 7,
            'description' => 'Papier', 'amount_cents' => 1500, 'receipt_no' => 'WE-1',
        ]);
        EaHour::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 8, 'minutes' => 90,
        ]);
        EaMonthlyReport::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'status' => 'closed', 'closed_at' => now(),
        ]);
        EaSignature::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5,
            'provider' => 'test-provider', 'status' => 'signed',
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5');

        $response->assertOk();
        $response->assertJsonPath('year', 2026);
        $response->assertJsonPath('month', 5);
        foreach (['lines', 'totals', 'checks', 'social_insurance', 'income_tax', 'report', 'signature'] as $key) {
            $this->assertArrayHasKey($key, $response->json());
        }
        $response->assertJsonPath('totals.income_cents', 12000);
        $response->assertJsonPath('totals.expense_cents', 2000);
        $response->assertJsonPath('totals.warehouse_cents', 1500);
        $response->assertJsonPath('totals.travel_cents', 0);
        $response->assertJsonPath('totals.av_cents', 0);
        $response->assertJsonPath('totals.vat_acquisition_cents', 0);
        $response->assertJsonPath('totals.hours_minutes', 90);
        $response->assertJsonPath('income_tax.profit_cents', 8500);
        $response->assertJsonPath('report.status', 'closed');
        $response->assertJsonPath('signature.status', 'signed');
        $response->assertJsonPath('signature.is_test', true);
    }

    /**
     * Regressionsfall für Issue #52: `lines[].warnings`/`lines[].hints` sind
     * Zeichenketten (Check-Nachricht bzw. -Hinweis), keine Check-Objekte. Ein
     * Objekt ließ `withWarning()` im Monatspanel mit
     * `text.startsWith is not a function` abstürzen.
     */
    public function test_month_line_warnings_and_hints_are_check_messages_as_strings(): void
    {
        $token = $this->tokenFor();

        EaEntry::create([
            'brand' => BrandRegistry::currentId(), 'year' => 2026, 'month' => 5, 'day' => null,
            'direction' => 'expense', 'kind_type' => 'Software', 'category' => 'IT',
            'description' => 'Abo ohne Tag', 'business_share' => 100,
            'amount_cents' => 1000, 'business_amount_cents' => 1000, 'receipt_no' => 'R-52',
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5');

        $response->assertOk();

        $line = null;
        foreach ($response->json('lines') as $candidate) {
            if ($candidate['description'] === 'Abo ohne Tag') {
                $line = $candidate;
                break;
            }
        }
        $this->assertNotNull($line, 'Die Buchung fehlt in den Monatszeilen.');

        foreach (['warnings', 'hints'] as $key) {
            $this->assertIsArray($line[$key]);
            foreach ($line[$key] as $value) {
                $this->assertIsString($value, sprintf('lines[].%s darf nur Strings enthalten.', $key));
            }
        }

        $this->assertContains('⚠ Tag fehlt.', $line['warnings']);
        $this->assertContains('💡 Bitte den Tag der Buchung (1–31) ergänzen.', $line['hints']);
    }

    public function test_month_defaults_to_the_current_booking_year_and_accepts_an_unpinned_year(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?month=1')
            ->assertOk()
            ->assertJsonPath('year', 2026);

        // 2027 ist buchbar und rechnet mit den Regeln von 2026.
        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2027&month=1')
            ->assertOk()
            ->assertJsonPath('year', 2027);

        // 2025 ist ein reines Regeljahr und kein Buchungsjahr.
        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2025&month=1')
            ->assertUnprocessable();
    }

    /** Ohne `year` gilt das laufende Buchungsjahr, nicht ein gepinnter Konstante. */
    public function test_month_without_a_year_defaults_to_the_current_booking_year(): void
    {
        $this->travelTo('2027-01-15 09:00:00');
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?month=1')
            ->assertOk()
            ->assertJsonPath('year', 2027);
    }

    public function test_month_close_is_idempotent_and_audited_once(): void
    {
        $token = $this->tokenFor();
        // D-124: der echte Abschluss verlangt die signierte Monatsfassung.
        $this->signedMonthlyPdf(2026, 5);

        $first = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/close', ['year' => 2026, 'month' => 5, 'note' => 'Abgeschlossen']);
        $first->assertOk();
        $first->assertJsonPath('report.status', 'closed');

        $second = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/close', ['year' => 2026, 'month' => 5, 'note' => 'Erneut']);
        $second->assertOk();
        $second->assertJsonPath('report.status', 'closed');

        $this->assertDatabaseCount('ea_monthly_reports', 1);
        $this->assertDatabaseHas('ea_monthly_reports', ['year' => 2026, 'month' => 5, 'status' => 'closed']);
        $this->assertDatabaseCount('ea_audit_logs', 1);
        $this->assertDatabaseHas('ea_audit_logs', ['action' => 'month_closed', 'subject_type' => 'ea_monthly_report']);
    }

    public function test_entry_accepts_day_category_description_and_exposes_checks(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', [
                'year' => 2026,
                'month' => 5,
                'day' => 31,
                'direction' => 'expense',
                'kind_type' => 'Software',
                'category' => 'Software',
                'description' => 'Abo',
                'business_share' => 100,
                'amount_cents' => 1000,
                'receipt_no' => 'B-31',
            ]);

        $response->assertCreated();
        $response->assertJsonPath('entry.day', 31);
        $response->assertJsonPath('entry.category', 'Software');
        $response->assertJsonPath('entry.description', 'Abo');
        $this->assertIsArray($response->json('entry.checks'));

        $listed = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/entries?year=2026');

        $listed->assertOk();
        $this->assertIsArray($listed->json('entries.0.checks'));
    }

    public function test_month_close_requires_authentication_and_a_valid_year(): void
    {
        $this->postJson('/api/management/ea/month/close', ['year' => 2026, 'month' => 5])->assertUnauthorized();

        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/close', ['year' => 2025, 'month' => 5])
            ->assertUnprocessable();
    }

    /**
     * #137 — der Monatsgewinn folgt Excel `Monat!J23`: A + WEB + AV + FR +
     * Erwerbsteuer. Eine gebuchte AfA erscheint über die Jahreszeile im
     * Anschaffungsmonat, nicht zusätzlich im Dezember.
     */
    public function test_month_profit_uses_all_sources_without_double_counting(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'direction' => 'income',
            'kind_type' => 'Dienstleistung', 'category' => 'Dienstleistung', 'e1a_code' => '9040', 'business_share' => 100,
            'amount_cents' => 50000, 'business_amount_cents' => 50000, 'receipt_no' => 'R-INC',
        ]);
        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'direction' => 'expense',
            'kind_type' => 'Software', 'category' => 'Software', 'e1a_code' => '9230', 'business_share' => 100,
            'amount_cents' => 2000, 'business_amount_cents' => 2000, 'receipt_no' => 'R-SOFT',
        ]);
        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'direction' => 'expense',
            'kind_type' => 'Ware', 'category' => 'Ware', 'e1a_code' => '9230', 'business_share' => 100,
            'amount_cents' => 10000, 'business_amount_cents' => 10000, 'receipt_no' => 'R-IG',
            'vat_kind' => 'IG-Erwerb 20 %',
        ]);

        // Nur der WE-Beleg zählt betrieblich; die zweite Zeile ist Dokumentation.
        EaWarehouseEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 7,
            'description' => 'Ware', 'amount_cents' => 3000, 'business_share' => 50,
            'receipt_no' => 'WE-1',
        ]);
        EaWarehouseEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 8,
            'description' => 'Dokumentation', 'amount_cents' => 999, 'business_share' => 100,
            'receipt_no' => 'R-DOC',
        ]);

        EaTravelTrip::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'receipt_no' => 'R-TRAVEL',
            'vehicle' => 'Privatauto', 'kilometres' => 120, 'passengers' => 0,
            'country' => 'Österreich', 'purpose' => 'Geschäftlich',
            'days' => 2, 'meals' => 1, 'with_receipts' => true, 'business_share' => 80,
            'kilometre_cents' => 3000, 'day_cents' => 1500, 'night_cents' => 500,
            'total_cents' => 5000, 'business_cents' => 4200, 'note' => 'Reise Mai',
        ]);

        $asset = EaAsset::create([
            'brand' => $brand, 'name' => 'AfA-Gut', 'invoice_no' => 'RE-AFA',
            'supplier' => 'Lieferant', 'purchase_date' => '2026-05-10', 'cost_cents' => 11110,
            'useful_life_years' => 10, 'business_share' => 100, 'method' => 'linear',
        ]);
        $plan = EaAssetYear::create([
            'brand' => $brand, 'ea_asset_id' => $asset->id, 'year' => 2026, 'scope' => 'business',
            'method' => 'linear', 'depreciation_cents' => 1111, 'book_value_cents' => 9999,
            'private_use_percent' => 0, 'private_use_cents' => 0, 'business_use_cents' => 1111,
            'status' => 'booked',
        ]);
        // Die zugehörige Systembuchung liegt im Dezember; sie darf den
        // Dezembergewinn nicht ein zweites Mal mindern.
        $afa = EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 12, 'day' => 31,
            'direction' => 'expense', 'kind_type' => 'AfA', 'category' => 'AfA',
            'description' => 'Jahresabschluss AfA-Gut', 'e1a_code' => '9130',
            'business_share' => 100, 'amount_cents' => 1111, 'business_amount_cents' => 1111,
            'receipt_no' => 'AV-'.$asset->id.'-2026',
        ]);
        $plan->update(['ea_entry_id' => $afa->id]);

        $may = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk();

        $may->assertJsonPath('totals.income_cents', 50000);
        $may->assertJsonPath('totals.expense_cents', 12000);
        $may->assertJsonPath('totals.warehouse_cents', 1500);
        $may->assertJsonPath('totals.travel_cents', 4200);
        $may->assertJsonPath('totals.av_cents', 1111);
        $may->assertJsonPath('totals.vat_acquisition_cents', 2000);
        // 50000 − 12000 − 1500 − 4200 − 1111 − 2000.
        $may->assertJsonPath('income_tax.profit_cents', 29189);

        $december = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=12')
            ->assertOk();

        // Die Dezember-AfA bleibt aus A und aus AV heraus (sie wurde im Mai
        // über die Jahreszeile berücksichtigt).
        $december->assertJsonPath('totals.expense_cents', 0);
        $december->assertJsonPath('totals.av_cents', 0);
        $december->assertJsonPath('income_tax.profit_cents', 0);
    }

    /** #253 — der Monats-Payload liefert den Journalbetrag für die KPI-Kachel getrennt von der A-Summe. */
    public function test_month_payload_exposes_journal_expense_for_the_expense_tile(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 6,
            'direction' => 'expense', 'kind_type' => 'Software', 'category' => 'Software', 'e1a_code' => '9230',
            'business_share' => 100, 'amount_cents' => 2000, 'business_amount_cents' => 2000,
        ]);
        // Manuelle AfA ohne verknüpfte Jahreszeile: im Journal, aber nicht in A.
        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 7,
            'direction' => 'expense', 'kind_type' => 'AfA', 'category' => 'AfA', 'e1a_code' => '9130',
            'business_share' => 100, 'amount_cents' => 1500, 'business_amount_cents' => 1500,
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk();

        $response->assertJsonPath('totals.expense_cents', 2000);
        $response->assertJsonPath('totals.journal_expense_cents', 3500);
        $response->assertJsonPath('totals.av_cents', 1500);

        $baCheck = null;
        foreach ($response->json('checks') as $check) {
            if ($check['code'] === 'BA-ART') {
                $baCheck = $check;
                break;
            }
        }
        $this->assertNotNull($baCheck, 'Die BA-ART-Prüfung fehlt im Monats-Payload.');
        $this->assertStringContainsString('35,00 €', $baCheck['message']);
    }
}
