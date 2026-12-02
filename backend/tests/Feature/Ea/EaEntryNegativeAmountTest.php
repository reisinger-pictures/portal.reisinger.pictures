<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaEntry;
use App\Support\BrandRegistry;

/**
 * Korrekturbuchungen mit negativen Beträgen (Portal-Feedback #1).
 *
 * Ein negativer Betrag ist eine reguläre Buchung: das Vorzeichen bleibt im
 * `amount_cents` und im `business_amount_cents` erhalten, Summen und die
 * E1A-Abstimmung bleiben konsistent. 0 und positive Beträge verhalten sich
 * unverändert.
 */
class EaEntryNegativeAmountTest extends EaBookkeepingTestCase
{
    public function test_a_negative_expense_is_stored_with_its_sign(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', [
                'year' => 2026,
                'month' => 3,
                'day' => 14,
                'direction' => 'expense',
                'kind_type' => 'Reisen/Diäten', 'category' => 'Reisen/Diäten',
                'description' => 'Korrektur Reisekosten',
                'e1a_code' => '9160',
                'business_share' => 100,
                'amount_cents' => -7000,
                'receipt_no' => 'R-2026-005',
            ]);

        $response->assertCreated()
            ->assertJsonPath('entry.amount_cents', -7000)
            ->assertJsonPath('entry.business_amount_cents', -7000)
            ->assertJsonPath('entry.e1a_code', '9160');

        $this->assertDatabaseHas('ea_entries', [
            'id' => $response->json('entry.id'),
            'brand' => BrandRegistry::currentId(),
            'amount_cents' => -7000,
            'business_amount_cents' => -7000,
        ]);
    }

    public function test_a_negative_amount_keeps_the_share_without_double_negation(): void
    {
        $token = $this->tokenFor();

        // −5,00 € bei 50 % Betriebsanteil sind −2,50 €, nicht +2,50 €.
        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', [
                'year' => 2026,
                'month' => 3,
                'day' => 15,
                'direction' => 'expense',
                'kind_type' => 'Reisen/Diäten', 'category' => 'Reisen/Diäten',
                'description' => 'Korrektur Reisekosten zum halben Anteil',
                'e1a_code' => '9160',
                'business_share' => 50,
                'amount_cents' => -500,
                'receipt_no' => 'A1-GUT',
            ]);

        $response->assertCreated()
            ->assertJsonPath('entry.amount_cents', -500)
            ->assertJsonPath('entry.business_amount_cents', -250);
    }

    public function test_update_accepts_a_negative_amount(): void
    {
        $token = $this->tokenFor();

        $entry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => 3, 'day' => 10,
            'direction' => 'income', 'kind_type' => 'Dienstleistung',
            'category' => 'Dienstleistung', 'description' => 'Korrektur Honorar',
            'e1a_code' => '9040', 'business_share' => 100,
            'amount_cents' => 10000, 'business_amount_cents' => 10000,
            'receipt_no' => 'B-2026-010',
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$entry->id, [
                'year' => 2026,
                'month' => 3,
                'day' => 10,
                'direction' => 'income',
                'kind_type' => 'Dienstleistung', 'category' => 'Dienstleistung',
                'description' => 'Korrektur Honorar',
                'e1a_code' => '9040',
                'business_share' => 100,
                'amount_cents' => -500,
                'receipt_no' => 'B-2026-010',
            ]);

        $response->assertOk()
            ->assertJsonPath('entry.amount_cents', -500)
            ->assertJsonPath('entry.business_amount_cents', -500);

        $this->assertSame(-500, (int) $entry->refresh()->business_amount_cents);
    }

    public function test_zero_and_positive_amounts_behave_unchanged(): void
    {
        $token = $this->tokenFor();

        $zero = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', [
                'year' => 2026,
                'month' => 4,
                'day' => 1,
                'direction' => 'expense',
                'kind_type' => 'Büromaterialien', 'category' => 'Büromaterialien',
                'description' => 'Büromaterialien ohne Betrag',
                'e1a_code' => '9230',
                'business_share' => 100,
                'amount_cents' => 0,
                'receipt_no' => 'B-2026-000',
            ]);

        $zero->assertCreated()
            ->assertJsonPath('entry.amount_cents', 0)
            ->assertJsonPath('entry.business_amount_cents', 0);

        $positive = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', [
                'year' => 2026,
                'month' => 4,
                'day' => 2,
                'direction' => 'expense',
                'kind_type' => 'Büromaterialien', 'category' => 'Büromaterialien',
                'description' => 'Büromaterialien zum halben Anteil',
                'e1a_code' => '9230',
                'business_share' => 50,
                'amount_cents' => 20000,
                'receipt_no' => 'B-2026-001',
            ]);

        $positive->assertCreated()
            ->assertJsonPath('entry.amount_cents', 20000)
            ->assertJsonPath('entry.business_amount_cents', 10000);
    }

    public function test_totals_and_the_e1a_reconciliation_stay_consistent(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        foreach ([
            ['direction' => 'income', 'kind_type' => 'Dienstleistung', 'category' => 'Dienstleistung', 'e1a_code' => '9040', 'amount_cents' => 100000],
            ['direction' => 'expense', 'kind_type' => 'Büromaterialien', 'e1a_code' => '9230', 'amount_cents' => 20000],
            ['direction' => 'expense', 'kind_type' => 'Reisen/Diäten', 'e1a_code' => '9160', 'amount_cents' => -7000],
        ] as $row) {
            EaEntry::create([
                'brand' => $brand,
                'year' => 2026, 'month' => 5, 'day' => 5,
                'category' => $row['kind_type'],
                'description' => 'Buchung '.$row['e1a_code'],
                'business_share' => 100,
                'business_amount_cents' => $row['amount_cents'],
                'receipt_no' => 'B-'.$row['e1a_code'],
                ...$row,
            ]);
        }

        $summary = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/summary?year=2026');

        $summary->assertOk()
            ->assertJsonPath('income_cents', 100000)
            ->assertJsonPath('expense_cents', 13000)
            ->assertJsonPath('profit_cents', 87000);

        $month = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5');

        $month->assertOk()
            ->assertJsonPath('totals.expense_cents', 13000)
            // #252: die negative Korrektur bleibt auf der Ausgabenseite negativ;
            // das Saldo der Zeile wird dadurch positiv (+70,00 €).
            ->assertJsonPath('e1_by_code.E1A.9160.income_cents', 0)
            ->assertJsonPath('e1_by_code.E1A.9160.expense_cents', -7000)
            ->assertJsonPath('e1_by_code.E1A.9040.income_cents', 100000)
            ->assertJsonPath('e1_by_code.E1A.9040.expense_cents', 0);

        $checks = collect($month->json('checks'));
        foreach (['BE-ART', 'BA-ART', 'ZA', 'E1A-E1B'] as $code) {
            $check = $checks->firstWhere('code', $code);
            $this->assertNotNull($check, 'Prüfung '.$code.' fehlt.');
            $this->assertTrue($check['ok'], sprintf(
                'Prüfung %s muss mit negativem Betrag konsistent bleiben: %s',
                $code,
                $check['message'],
            ));
        }
    }
}
