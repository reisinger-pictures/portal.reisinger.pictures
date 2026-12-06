<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\UserRole;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Services\Ea\EaKindService;
use App\Support\BrandRegistry;

/**
 * EAR · POST /management/ea/leistungstausch (D-115).
 *
 * Ein Benutzeraufruf bucht zwei Journalzeilen — Einnahme und Ausgabe — mit
 * derselben Belegnummer und denselben Stammdaten. Beide Seiten kommen
 * ausdrücklich aus dem Dialog; Beträge und Betriebsanteile bleiben unabhängig.
 * Unbekannte Arten und ungültige Anteile fallen geschlossen, ohne Teilbuchung.
 */
class EaLeistungstauschApiTest extends EaBookkeepingTestCase
{
    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'year' => 2026,
            'month' => 3,
            'day' => 12,
            'description' => 'Tausch Fotoshooting gegen Webdesign',
            'receipt_no' => 'LT-2026-001',
            'income' => [
                'type' => 'Leistungstausch',
                'amount_cents' => 10000,
                'business_share' => 100,
            ],
            'expense' => [
                'type' => 'Leistungstausch',
                'amount_cents' => 7000,
                'business_share' => 60,
            ],
        ], $overrides);
    }

    /**
     * Payload des generischen Einzelbuchungs-Endpunkts für eine Seite des
     * Tauschs; individuell überschrieben werden nur Richtung und Beträge.
     *
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function entryPayload(array $overrides = []): array
    {
        return array_merge([
            'year' => 2026,
            'month' => 3,
            'day' => 12,
            'direction' => 'expense',
            'kind_type' => 'Leistungstausch', 'category' => 'Leistungstausch',
            'description' => 'Tausch Fotoshooting gegen Webdesign',
            'business_share' => 60,
            'amount_cents' => 5000,
            'receipt_no' => 'LT-2026-100',
        ], $overrides);
    }

    public function test_one_request_books_both_sides_with_independent_amounts_and_shares(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/leistungstausch', $this->payload())
            ->assertCreated()
            ->assertJsonPath('income.direction', 'income')
            ->assertJsonPath('expense.direction', 'expense')
            ->assertJsonPath('income.kind_type', 'Leistungstausch')
            ->assertJsonPath('expense.kind_type', 'Leistungstausch')
            ->assertJsonPath('income.category', 'Leistungstausch')
            ->assertJsonPath('expense.category', 'Leistungstausch')
            // D-114: Leistungstausch ist in beiden gepinnten Listen auf 9040 gepinnt.
            ->assertJsonPath('income.e1a_code', '9040')
            ->assertJsonPath('expense.e1a_code', '9040')
            ->assertJsonPath('income.amount_cents', 10000)
            ->assertJsonPath('income.business_share', 100)
            ->assertJsonPath('income.business_amount_cents', 10000)
            ->assertJsonPath('expense.amount_cents', 7000)
            ->assertJsonPath('expense.business_share', 60)
            ->assertJsonPath('expense.business_amount_cents', 4200)
            // Die Prüfliste wird wie bei den Einzelbuchungen mitgeliefert.
            ->assertJsonPath('income.checks.0.code', 'CATEGORY')
            ->assertJsonPath('income.checks.0.ok', true);

        $this->assertSame(2, EaEntry::forCurrentBrand()->count());

        $income = EaEntry::forCurrentBrand()->where('direction', 'income')->firstOrFail();
        $expense = EaEntry::forCurrentBrand()->where('direction', 'expense')->firstOrFail();

        $this->assertSame('LT-2026-001', $income->receipt_no);
        $this->assertSame('Tausch Fotoshooting gegen Webdesign', $income->description);
        $this->assertSame(2026, $income->year);
        $this->assertSame(3, $income->month);
        $this->assertSame(12, $income->day);
        $this->assertSame('Leistungstausch', $income->category);
        $this->assertSame('9040', $income->e1a_code);
        $this->assertSame(10000, $income->amount_cents);
        $this->assertSame(10000, $income->business_amount_cents);

        $this->assertSame('LT-2026-001', $expense->receipt_no);
        $this->assertSame('Tausch Fotoshooting gegen Webdesign', $expense->description);
        $this->assertSame(2026, $expense->year);
        $this->assertSame(3, $expense->month);
        $this->assertSame(12, $expense->day);
        $this->assertSame('Leistungstausch', $expense->category);
        $this->assertSame('9040', $expense->e1a_code);
        $this->assertSame(7000, $expense->amount_cents);
        $this->assertSame(4200, $expense->business_amount_cents);
        $this->assertDatabaseHas('ea_entries', [
            'id' => $expense->id,
            'brand' => BrandRegistry::currentId(),
        ]);

        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'leistungstausch_created',
            'subject_type' => 'ea_entry',
            'subject_id' => $expense->id,
        ]);
        $this->assertSame(1, EaAuditLog::where('action', 'leistungstausch_created')->count());
    }

    public function test_both_rows_share_the_receipt_number_and_master_data(): void
    {
        $token = $this->tokenFor();

        // Die Art wird getrimmt und ohne Groß-/Kleinschreibung aufgelöst; die
        // gespeicherte Kategorie ist der kanonische Name der Katalogzeile.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/leistungstausch', $this->payload([
                'receipt_no' => 'LT-2026-002',
                'description' => 'Tausch Website gegen Portrait',
                'expense' => [
                    'type' => '  leistungstausch ',
                    'amount_cents' => 25000,
                    'business_share' => 80,
                ],
            ]))
            ->assertCreated()
            ->assertJsonPath('income.receipt_no', 'LT-2026-002')
            ->assertJsonPath('expense.receipt_no', 'LT-2026-002')
            ->assertJsonPath('expense.category', 'Leistungstausch');

        $rows = EaEntry::forCurrentBrand()->orderBy('id')->get();

        $this->assertCount(2, $rows);
        $this->assertNotSame($rows[0]->id, $rows[1]->id);
        $this->assertSame($rows[0]->receipt_no, $rows[1]->receipt_no);
        $this->assertSame($rows[0]->description, $rows[1]->description);
        $this->assertSame($rows[0]->year, $rows[1]->year);
        $this->assertSame($rows[0]->month, $rows[1]->month);
        $this->assertSame($rows[0]->day, $rows[1]->day);
    }

    public function test_an_unknown_income_kind_is_rejected_without_rows(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/leistungstausch', $this->payload([
                'income' => [
                    'type' => 'Erfundene Einnahmenart',
                    'amount_cents' => 10000,
                    'business_share' => 100,
                ],
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors(['income.type']);

        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_an_unknown_expense_kind_is_rejected_without_rows(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/leistungstausch', $this->payload([
                'expense' => [
                    'type' => 'Erfundene Ausgabenart',
                    'amount_cents' => 7000,
                    'business_share' => 60,
                ],
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors(['expense.type']);

        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_a_business_share_outside_the_five_percent_steps_is_rejected_without_rows(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/leistungstausch', $this->payload([
                'expense' => [
                    'type' => 'Leistungstausch',
                    'amount_cents' => 7000,
                    'business_share' => 33,
                ],
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors(['expense.business_share']);

        $this->assertDatabaseCount('ea_entries', 0);
    }

    /** D-136: die Buchung bleibt möglich und macht den abgeschlossenen Monat dirty. */
    public function test_a_closed_month_allows_the_barter_booking_and_marks_it_dirty(): void
    {
        $token = $this->tokenFor();
        $this->signedMonthlyPdf(2026, 3);

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 3,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/leistungstausch', $this->payload())
            ->assertCreated();

        $this->assertDatabaseCount('ea_entries', 2);
        $report = EaMonthlyReport::forCurrentBrand()->where('year', 2026)->where('month', 3)->firstOrFail();
        $this->assertSame('open', (string) $report->status);
        $dirtied = EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->firstOrFail();
        $this->assertContains(['year' => 2026, 'month' => 3], $dirtied->payload['affected_months']);
    }

    /**
     * D-114: „Leistungstausch" steht in beiden Listen. Der generische
     * Einzelbuchungs-Endpunkt löst die Art deshalb in der gesendeten Richtung
     * auf, statt sie als mehrdeutig abzulehnen; die Kennzahl ist auf beiden
     * Seiten 9040.
     */
    public function test_a_dual_listed_kind_is_booked_through_the_generic_endpoint_in_both_directions(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload([
                'direction' => 'expense',
                'business_share' => 60,
                'amount_cents' => 5000,
                'receipt_no' => 'LT-2026-101',
            ]))
            ->assertCreated()
            ->assertJsonPath('entry.direction', 'expense')
            ->assertJsonPath('entry.kind_type', 'Leistungstausch')
            ->assertJsonPath('entry.category', 'Leistungstausch')
            ->assertJsonPath('entry.e1a_code', '9040')
            ->assertJsonPath('entry.business_amount_cents', 3000);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload([
                'direction' => 'income',
                'business_share' => 100,
                'amount_cents' => 5000,
                'receipt_no' => 'LT-2026-102',
            ]))
            ->assertCreated()
            ->assertJsonPath('entry.direction', 'income')
            ->assertJsonPath('entry.kind_type', 'Leistungstausch')
            ->assertJsonPath('entry.category', 'Leistungstausch')
            ->assertJsonPath('entry.e1a_code', '9040')
            ->assertJsonPath('entry.business_amount_cents', 5000);

        $this->assertDatabaseHas('ea_entries', [
            'brand' => BrandRegistry::currentId(),
            'direction' => 'expense',
            'kind_type' => 'Leistungstausch',
            'category' => 'Leistungstausch',
            'e1a_code' => '9040',
            'business_amount_cents' => 3000,
        ]);
        $this->assertDatabaseHas('ea_entries', [
            'brand' => BrandRegistry::currentId(),
            'direction' => 'income',
            'kind_type' => 'Leistungstausch',
            'category' => 'Leistungstausch',
            'e1a_code' => '9040',
            'business_amount_cents' => 5000,
        ]);
        $this->assertSame(2, EaEntry::forCurrentBrand()->count());
    }

    /**
     * Derselbe Schreibpfad prüft auch beim Bearbeiten: eine bestehende
     * Ausgabenzeile der doppelt geführten Art bleibt bearbeitbar, weil die
     * Richtung des Requests die Katalogzeile eindeutig macht.
     */
    public function test_a_dual_listed_kind_can_be_edited_through_the_generic_endpoint(): void
    {
        $token = $this->tokenFor();

        $id = (int) $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload([
                'direction' => 'expense',
                'receipt_no' => 'LT-2026-103',
            ]))
            ->assertCreated()
            ->json('entry.id');

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$id, $this->entryPayload([
                'direction' => 'expense',
                'description' => 'Korrigierter Tausch',
                'business_share' => 50,
                'amount_cents' => 9000,
                'receipt_no' => 'LT-2026-103',
            ]))
            ->assertOk()
            ->assertJsonPath('entry.id', $id)
            ->assertJsonPath('entry.direction', 'expense')
            ->assertJsonPath('entry.description', 'Korrigierter Tausch')
            ->assertJsonPath('entry.kind_type', 'Leistungstausch')
            ->assertJsonPath('entry.category', 'Leistungstausch')
            ->assertJsonPath('entry.e1a_code', '9040')
            ->assertJsonPath('entry.amount_cents', 9000)
            ->assertJsonPath('entry.business_amount_cents', 4500);

        $entry = EaEntry::forCurrentBrand()->findOrFail($id);

        $this->assertSame('Leistungstausch', $entry->kind_type);
        $this->assertSame('Leistungstausch', $entry->category);
        $this->assertSame('9040', $entry->e1a_code);
        $this->assertSame(9000, $entry->amount_cents);
        $this->assertSame(4500, $entry->business_amount_cents);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
    }

    /**
     * Der Vertrag für einseitige Arten bleibt unverändert: die Auflösung in
     * der gesendeten Richtung gilt nur für Arten, die in beiden Listen stehen.
     */
    public function test_a_single_direction_kind_stays_rejected_in_the_wrong_direction(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload([
                'kind_type' => 'Dienstleistung', 'category' => 'Dienstleistung',
                'direction' => 'expense',
                'receipt_no' => 'LT-2026-104',
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors(['direction'])
            ->assertJsonMissingValidationErrors(['kind_type', 'category']);

        $this->assertDatabaseCount('ea_entries', 0);
    }

    /**
     * EUE-033/EUE-048: eine Seite mit Betriebsanteil 0 ist vollständig privat
     * und trägt keine Kennzahl; der Betriebsbetrag ist 0 Cent, nicht der
     * Bruttobetrag.
     */
    public function test_a_zero_business_share_side_keeps_no_e1a_code(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/leistungstausch', $this->payload([
                'income' => [
                    'type' => 'Leistungstausch',
                    'amount_cents' => 12345,
                    'business_share' => 0,
                ],
            ]))
            ->assertCreated()
            ->assertJsonPath('income.e1a_code', null)
            ->assertJsonPath('income.business_share', 0)
            ->assertJsonPath('income.amount_cents', 12345)
            ->assertJsonPath('income.business_amount_cents', 0)
            ->assertJsonPath('expense.e1a_code', '9040')
            ->assertJsonPath('expense.business_amount_cents', 4200);

        $income = EaEntry::forCurrentBrand()->where('direction', 'income')->firstOrFail();
        $expense = EaEntry::forCurrentBrand()->where('direction', 'expense')->firstOrFail();

        $this->assertNull($income->e1a_code);
        $this->assertSame(0, $income->business_share);
        $this->assertSame(12345, $income->amount_cents);
        $this->assertSame(0, $income->business_amount_cents);
        $this->assertSame('9040', $expense->e1a_code);
    }

    /** Ein Tag außerhalb des Kalendermonats entsteht nicht als Buchung. */
    public function test_a_day_outside_the_calendar_month_is_rejected_without_rows(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/leistungstausch', $this->payload([
                'month' => 2,
                'day' => 30,
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors(['day'])
            ->assertJsonPath('errors.day.0', 'Der Tag liegt nicht im gewählten Monat.');

        $this->assertDatabaseCount('ea_entries', 0);
    }

    /**
     * Die Listen sind je Brand memoisiert; `save()` muss das Memo leeren,
     * sonst liefert dieselbe Service-Instanz nach dem PUT weiter die
     * Vorgaben. Der Test bindet den Service als Singleton, damit PUT und das
     * nachfolgende GET wirklich dieselbe Instanz sehen — ohne geleertes Memo
     * antwortet das GET dann mit der alten Liste.
     */
    public function test_a_saved_kind_list_is_read_back_by_the_same_instance_after_the_put(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $this->app->singleton(EaKindService::class);

        $before = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/kinds')
            ->assertOk();

        $this->assertContains('Leistungstausch', array_column($before->json('expense'), 'type'));

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [['type' => 'Werkzeug', 'e1a' => null, 'share_percent' => null]],
                'income' => [['type' => 'Leistungstausch', 'e1a' => '9040', 'share_percent' => null]],
            ])
            ->assertOk()
            ->assertJsonCount(1, 'expense')
            ->assertJsonPath('expense.0.type', 'Werkzeug');

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/kinds')
            ->assertOk()
            ->assertJsonCount(1, 'expense')
            ->assertJsonPath('expense.0.type', 'Werkzeug')
            ->assertJsonCount(1, 'income')
            ->assertJsonPath('income.0.type', 'Leistungstausch');

        $kinds = app(EaKindService::class);

        $this->assertSame(['Werkzeug'], array_column($kinds->lists()['expense'], 'type'));

        $resolved = $kinds->resolveKind('Leistungstausch', 'expense');
        $this->assertIsArray($resolved);
        $this->assertSame('income', $resolved['direction']);
    }
}
