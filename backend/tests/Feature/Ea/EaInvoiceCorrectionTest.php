<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\UserRole;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Rules\NotFutureDate;
use App\Services\Ea\EaInvoiceCorrectionService;
use App\Services\Ea\EaInvoiceTakeoverData;
use App\Services\Ea\EaInvoiceTakeoverService;
use App\Support\BrandRegistry;
use InvalidArgumentException;

class EaInvoiceCorrectionTest extends EaBookkeepingTestCase
{
    private const URL = '/api/management/ea/entries/invoice-corrections';

    private const INVOICE = 'P-2026-0001-0001';

    private function bookInvoice(int $amountCents = 10000, string $brand = 'rp', string $number = self::INVOICE): EaEntry
    {
        $entry = app(EaInvoiceTakeoverService::class)->takeover(new EaInvoiceTakeoverData(
            externalId: 'invoice:'.$number,
            source: EaInvoiceTakeoverData::SOURCE_ORDER_INVOICE,
            invoiceNumber: $number,
            amountCents: $amountCents,
            year: 2026,
            month: 5,
            day: 4,
            brand: $brand,
        ));
        $this->assertNotNull($entry);

        return $entry;
    }

    /**
     * Raw booking row for the #384 cross-prefix cases below: the external_id
     * (and therefore the correction stage that may find the row) is set by
     * the caller, everything else mirrors a booked invoice.
     *
     * @param  array<string, mixed>  $overrides
     */
    private function rawEntry(array $overrides = []): EaEntry
    {
        return EaEntry::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'direction' => 'income',
            'kind_type' => 'Dienstleistung',
            'category' => 'Dienstleistung',
            'e1a_code' => '9040',
            'business_share' => 100,
            'amount_cents' => 10000,
            'business_amount_cents' => 10000,
            'receipt_no' => 'R-2026-777',
            'external_id' => null,
            'description' => 'Manuelle Einnahme',
        ], $overrides));
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'invoice_number' => self::INVOICE,
            'refund_cents' => 7000,
            'reason' => 'Teilweise erstattet',
            'year' => 2026,
            'month' => 5,
            'day' => 4,
        ], $overrides);
    }

    public function test_partial_refund_is_booked_as_negative_income_and_reduces_net_revenue(): void
    {
        $original = $this->bookInvoice(10000);
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload())
            ->assertCreated()
            ->assertJsonPath('entry.amount_cents', -7000)
            ->assertJsonPath('entry.business_amount_cents', -7000)
            ->assertJsonPath('entry.direction', 'income')
            ->assertJsonPath('entry.category', 'Rechnungskorrektur')
            ->assertJsonPath('entry.receipt_no', self::INVOICE)
            ->assertJsonPath('entry.e1a_code', '9040')
            ->assertJsonPath('entry.description', 'Rechnungskorrektur: Teilweise erstattet')
            ->assertJsonPath('entry.external_id', 'invoice-correction:'.self::INVOICE.':7000:2026-5-4')
            ->assertJsonPath('entry.year', 2026)
            ->assertJsonPath('entry.month', 5)
            ->assertJsonPath('entry.day', 4);

        $this->assertDatabaseCount('ea_entries', 2);
        $this->assertDatabaseHas('ea_entries', [
            'id' => $original->id,
            'amount_cents' => 10000,
            'business_amount_cents' => 10000,
        ]);
        $this->assertDatabaseHas('ea_entries', [
            'brand' => BrandRegistry::currentId(),
            'direction' => 'income',
            'amount_cents' => -7000,
            'business_amount_cents' => -7000,
            'business_share' => 100,
            'category' => 'Rechnungskorrektur',
            'kind_type' => 'Dienstleistung',
            'e1a_code' => '9040',
            'receipt_no' => self::INVOICE,
            'description' => 'Rechnungskorrektur: Teilweise erstattet',
            'note' => null,
            'external_id' => 'invoice-correction:'.self::INVOICE.':7000:2026-5-4',
        ]);

        $audit = EaAuditLog::where('action', 'invoice_correction_created')->firstOrFail();
        $this->assertSame('ea_entry', $audit->subject_type);
        $this->assertSame(self::INVOICE, $audit->payload['invoice_number']);
        $this->assertSame(7000, $audit->payload['refund_cents']);
        $this->assertSame(3000, $audit->payload['retained_cents']);
        $this->assertSame(2026, $audit->payload['year']);
        $this->assertSame(5, $audit->payload['month']);
        $this->assertSame(100, $audit->payload['business_share']);

        $totals = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/entries?year=2026')
            ->assertOk()
            ->json('totals');
        $this->assertSame(3000, $totals['income_cents']);
        $this->assertSame(0, $totals['expense_cents']);
    }

    /**
     * #454 (Owner Option 1 — API an UI): ein Zukunftsdatum der Korrektur wird
     * serverseitig mit 422 abgelehnt; heute bleibt zulässig.
     *
     * @return array{year: int, month: int, day: int}
     */
    private function dateParts(\DateTimeInterface $date): array
    {
        return [
            'year' => (int) $date->format('Y'),
            'month' => (int) $date->format('n'),
            'day' => (int) $date->format('j'),
        ];
    }

    public function test_a_future_correction_date_is_rejected_and_today_is_accepted(): void
    {
        $this->bookInvoice(10000);
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload($this->dateParts(now()->addDay())))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('day');

        $this->assertSame(NotFutureDate::MESSAGE, $response->json('errors.day.0'));
        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertSame(0, EaAuditLog::where('action', 'invoice_correction_created')->count());

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload($this->dateParts(now())))
            ->assertCreated();

        $this->assertDatabaseCount('ea_entries', 2);
    }

    public function test_an_impossible_correction_date_is_rejected(): void
    {
        $this->bookInvoice(10000);

        // #455: der 30. Februar ist kein Kalendertag.
        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson(self::URL, $this->payload([
                'year' => (int) now()->format('Y'),
                'month' => 2,
                'day' => 30,
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('day');

        $this->assertSame(NotFutureDate::CALENDAR_MESSAGE, $response->json('errors.day.0'));
        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertSame(0, EaAuditLog::where('action', 'invoice_correction_created')->count());
    }

    public function test_replay_returns_the_same_entry_without_a_second_row_or_audit(): void
    {
        $this->bookInvoice();

        $first = $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson(self::URL, $this->payload())
            ->assertCreated()
            ->json('entry.id');
        $second = $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson(self::URL, $this->payload())
            ->assertCreated()
            ->json('entry.id');

        $this->assertSame($first, $second);
        $this->assertDatabaseCount('ea_entries', 2);
        $this->assertSame(1, EaAuditLog::where('action', 'invoice_correction_created')->count());
    }

    public function test_successive_partial_refunds_reduce_the_invoice_down_to_zero(): void
    {
        $this->bookInvoice(10000);
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['refund_cents' => 7000, 'month' => 5, 'day' => 4]))
            ->assertCreated();
        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['refund_cents' => 3000, 'month' => 6, 'day' => 4]))
            ->assertCreated()
            ->assertJsonPath('entry.amount_cents', -3000);

        $this->assertDatabaseCount('ea_entries', 3);
        $this->assertDatabaseHas('ea_entries', [
            'category' => 'Rechnungskorrektur',
            'direction' => 'income',
            'amount_cents' => -3000,
            'business_amount_cents' => -3000,
            'receipt_no' => self::INVOICE,
            'external_id' => 'invoice-correction:'.self::INVOICE.':3000:2026-6-4',
        ]);

        $audits = EaAuditLog::where('action', 'invoice_correction_created')->orderBy('id')->get();
        $this->assertCount(2, $audits);
        $this->assertSame(3000, $audits->first()->payload['retained_cents']);
        $this->assertSame(0, $audits->last()->payload['retained_cents']);

        $totals = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/entries?year=2026')
            ->assertOk()
            ->json('totals');
        $this->assertSame(0, $totals['income_cents']);
        $this->assertSame(0, $totals['expense_cents']);
    }

    public function test_refund_beyond_the_remaining_amount_is_rejected(): void
    {
        $this->bookInvoice(10000);
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['refund_cents' => 7000, 'month' => 5, 'day' => 4]))
            ->assertCreated();
        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['refund_cents' => 3000, 'month' => 6, 'day' => 4]))
            ->assertCreated();

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['refund_cents' => 1, 'month' => 7, 'day' => 4]))
            ->assertUnprocessable()
            ->assertJsonPath('message', 'Die Summe der Rückzahlungen darf den Rechnungsbetrag nicht überschreiten.');

        $this->assertDatabaseCount('ea_entries', 3);
        $this->assertSame(2, EaAuditLog::where('action', 'invoice_correction_created')->count());
    }

    /**
     * #73: Eine bereits festgeschriebene Teilrückzahlung zählt in die
     * Summengrenze, auch wenn sie nicht über diesen Endpunkt gebucht wurde.
     * Die direkt vor dem Request angelegte Zeile liegt außerhalb der
     * Transaktion der Anfrage: lehnt die Summengrenze ab und rollbackt die
     * Anfrage, bleibt der Beleg trotzdem stehen. Die Grenze wird mit der
     * deutschen 422 gemeldet; die abgelehnte Anfrage schreibt weder eine
     * weitere Zeile noch ein Audit.
     */
    public function test_a_previously_booked_partial_refund_is_included_in_the_sum_limit(): void
    {
        $this->bookInvoice(10000);

        // Eine parallele Korrektur über 7000 ct ist bereits festgeschrieben.
        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 5,
            'direction' => 'income',
            'kind_type' => 'Dienstleistung',
            'category' => 'Rechnungskorrektur',
            'e1a_code' => '9040',
            'business_share' => 100,
            'amount_cents' => -7000,
            'business_amount_cents' => -7000,
            'receipt_no' => self::INVOICE,
            'description' => 'Rechnungskorrektur: Parallel gebucht',
            'note' => null,
            'external_id' => 'invoice-correction:'.self::INVOICE.':7000:2026-5-5',
        ]);

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson(self::URL, $this->payload())
            ->assertUnprocessable()
            ->assertJsonPath('message', 'Die Summe der Rückzahlungen darf den Rechnungsbetrag nicht überschreiten.');

        $this->assertDatabaseCount('ea_entries', 2);
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('category', 'Rechnungskorrektur')->count());
        $this->assertSame(0, EaAuditLog::where('action', 'invoice_correction_created')->count());
    }

    public function test_replay_after_the_target_month_was_closed_is_still_a_noop(): void
    {
        $this->bookInvoice();
        $token = $this->tokenFor();

        $first = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload())
            ->assertCreated()
            ->json('entry.id');

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'status' => 'closed',
        ]);

        $second = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload())
            ->assertCreated()
            ->json('entry.id');

        $this->assertSame($first, $second);
        $this->assertDatabaseCount('ea_entries', 2);
        $this->assertSame(1, EaAuditLog::where('action', 'invoice_correction_created')->count());
    }

    public function test_zero_refund_error_names_a_euro_minimum(): void
    {
        $this->bookInvoice();

        $this->expectException(InvalidArgumentException::class);
        $this->expectExceptionMessage('Der Rückzahlungsbetrag muss mindestens 0,01 € betragen.');

        app(EaInvoiceCorrectionService::class)->correct(self::INVOICE, 0, 2026, 5, 4, 'Test');
    }

    public function test_refund_larger_than_the_invoice_is_rejected(): void
    {
        $this->bookInvoice(10000);

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson(self::URL, $this->payload(['refund_cents' => 10001]))
            ->assertUnprocessable();

        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertSame(0, EaAuditLog::where('action', 'invoice_correction_created')->count());
    }

    public function test_zero_refund_fails_validation(): void
    {
        $this->bookInvoice();

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson(self::URL, $this->payload(['refund_cents' => 0]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('refund_cents');

        $this->assertDatabaseCount('ea_entries', 1);
    }

    /**
     * #384: eine bezahlte Vorbereitung bucht mit `invoice-preparation:<id>`;
     * die Korrektur findet sie über die in der Abschlussvorbereitung
     * vergebene `R-…`-Nummer (`receipt_no`) — nicht über eine vom Client
     * gelieferte Nummer. Guards (Betrag, Summengrenze, Replay) gelten für
     * diese Zeile wie für den Altbestand.
     */
    public function test_a_paid_preparation_booking_can_be_corrected_by_its_assigned_receipt_number(): void
    {
        $token = $this->tokenFor();

        $preparationId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/invoice-preparations', [
                'year' => 2026, 'month' => 5, 'day' => 12, 'amount_cents' => 10000,
            ])
            ->assertCreated()
            ->json('preparation.id');

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/invoice-preparations/'.$preparationId.'/mark-paid', ['paid_date' => '2026-05-20'])
            ->assertOk();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026, 'month' => 5])
            ->assertOk()
            ->assertJsonPath('prepared.r', 1);

        $original = EaEntry::forCurrentBrand()
            ->where('external_id', 'invoice-preparation:'.$preparationId)
            ->firstOrFail();
        $this->assertSame('R-2026-001', $original->receipt_no);
        $this->assertSame('income', $original->direction);
        $this->assertSame(10000, (int) $original->amount_cents);

        // Die Buchung ist im Listing korrigierbar — der Dialog kann öffnen.
        $listed = collect($this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/entries?year=2026')
            ->assertOk()
            ->json('entries'))->firstWhere('id', $original->id);
        $this->assertIsArray($listed);
        $this->assertTrue($listed['correctable']);

        $correctionId = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload([
                'invoice_number' => 'R-2026-001',
                'refund_cents' => 7000,
                'reason' => 'Extern erstattet',
                'month' => 5,
                'day' => 21,
            ]))
            ->assertCreated()
            ->assertJsonPath('entry.amount_cents', -7000)
            ->assertJsonPath('entry.business_amount_cents', -7000)
            ->assertJsonPath('entry.direction', 'income')
            ->assertJsonPath('entry.category', 'Rechnungskorrektur')
            ->assertJsonPath('entry.receipt_no', 'R-2026-001')
            ->assertJsonPath('entry.external_id', 'invoice-correction:R-2026-001:7000:2026-5-21')
            ->json('entry.id');

        $this->assertDatabaseCount('ea_entries', 2);
        $this->assertSame(10000, (int) $original->fresh()->amount_cents);
        $this->assertSame('R-2026-001', $original->fresh()->receipt_no);
        $audit = EaAuditLog::where('action', 'invoice_correction_created')->firstOrFail();
        $this->assertSame('R-2026-001', $audit->payload['invoice_number']);
        $this->assertSame(3000, $audit->payload['retained_cents']);

        // Replay über denselben Fallback bleibt ein No-op.
        $replayId = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload([
                'invoice_number' => 'R-2026-001',
                'refund_cents' => 7000,
                'reason' => 'Extern erstattet',
                'month' => 5,
                'day' => 21,
            ]))
            ->assertCreated()
            ->json('entry.id');
        $this->assertSame($correctionId, $replayId);
        $this->assertDatabaseCount('ea_entries', 2);
        $this->assertSame(1, EaAuditLog::where('action', 'invoice_correction_created')->count());
    }

    /**
     * #384 second stage guard: only a booking whose external_id carries the
     * `invoice-preparation:` prefix may be found by its receipt number — a
     * manual entry that merely shares the receipt text stays uncorrectable
     * (EaInvoiceCorrectionService lines 60–71).
     */
    public function test_a_manual_entry_with_the_same_receipt_number_is_not_correctable(): void
    {
        $manual = $this->rawEntry();

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson(self::URL, $this->payload([
                'invoice_number' => 'R-2026-777',
                'refund_cents' => 1000,
            ]))
            ->assertNotFound()
            ->assertJsonPath('message', 'Rechnung nicht gefunden.');

        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertSame(10000, (int) $manual->fresh()->amount_cents);
        $this->assertSame(0, EaAuditLog::where('action', 'invoice_correction_created')->count());
    }

    /**
     * #384 two-stage order: the legacy `invoice:<nummer>` lookup runs first;
     * the `invoice-preparation:` fallback by receipt_no only applies when no
     * legacy row matches. A refund above the legacy row's amount is rejected
     * even though the preparation booking for the same number is larger.
     */
    public function test_the_legacy_invoice_stage_wins_over_the_preparation_fallback(): void
    {
        $this->rawEntry([
            'receipt_no' => 'R-2026-888',
            'external_id' => 'invoice:R-2026-888',
            'amount_cents' => 4000,
            'business_amount_cents' => 4000,
        ]);
        $this->rawEntry([
            'receipt_no' => 'R-2026-888',
            'external_id' => 'invoice-preparation:99',
            'amount_cents' => 10000,
            'business_amount_cents' => 10000,
        ]);

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson(self::URL, $this->payload([
                'invoice_number' => 'R-2026-888',
                'refund_cents' => 7000,
            ]))
            ->assertUnprocessable()
            ->assertJsonPath('message', 'Die Rückzahlung darf den Rechnungsbetrag nicht überschreiten.');

        $this->assertDatabaseCount('ea_entries', 2);
        $this->assertSame(0, EaAuditLog::where('action', 'invoice_correction_created')->count());
    }

    /** #384: the preparation fallback is brand-scoped like the legacy stage. */
    public function test_a_foreign_brand_preparation_booking_is_not_found(): void
    {
        $this->rawEntry([
            'brand' => self::OTHER_BRAND,
            'receipt_no' => 'R-2026-999',
            'external_id' => 'invoice-preparation:99',
        ]);

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson(self::URL, $this->payload([
                'invoice_number' => 'R-2026-999',
                'refund_cents' => 1000,
            ]))
            ->assertNotFound()
            ->assertJsonPath('message', 'Rechnung nicht gefunden.');

        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertSame(0, EaAuditLog::where('action', 'invoice_correction_created')->count());
    }

    public function test_unknown_invoice_number_is_not_found(): void
    {
        $this->bookInvoice();

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson(self::URL, $this->payload(['invoice_number' => 'P-2026-9999-9999']))
            ->assertNotFound()
            ->assertJsonPath('message', 'Rechnung nicht gefunden.');

        $this->assertDatabaseCount('ea_entries', 1);
    }

    public function test_invoice_of_another_brand_is_not_found(): void
    {
        $this->bookInvoice(10000, self::OTHER_BRAND);

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson(self::URL, $this->payload())
            ->assertNotFound();

        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $this->assertDatabaseCount('ea_entries', 1);
    }

    /** D-136: die Korrektur bleibt möglich und markiert den Monat dirty. */
    public function test_a_closed_month_can_be_corrected_and_marks_it_dirty(): void
    {
        $this->bookInvoice();
        $this->signedMonthlyPdf(2026, 5);
        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'status' => 'closed',
        ]);

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson(self::URL, $this->payload())
            ->assertCreated();

        $this->assertDatabaseCount('ea_entries', 2);
        $this->assertSame(1, EaAuditLog::where('action', 'invoice_correction_created')->count());
        $this->assertSame('open', (string) EaMonthlyReport::forCurrentBrand()
            ->where('year', 2026)->where('month', 5)->firstOrFail()->status);
        $dirtied = EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->firstOrFail();
        $this->assertContains(['year' => 2026, 'month' => 5], $dirtied->payload['affected_months']);
    }

    public function test_unauthenticated_request_is_rejected(): void
    {
        $this->bookInvoice();

        $this->postJson(self::URL, $this->payload())->assertUnauthorized();

        $this->assertDatabaseCount('ea_entries', 1);
    }

    public function test_role_without_accounting_capability_is_forbidden(): void
    {
        $this->bookInvoice();

        $this->withHeaders($this->bearer($this->tokenFor(UserRole::PHOTOGRAPHER->value)))
            ->postJson(self::URL, $this->payload())
            ->assertForbidden();

        $this->assertDatabaseCount('ea_entries', 1);
    }
}
