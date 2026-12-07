<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\Brand;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Services\Ea\EaInvoicePreparationService;
use App\Support\BrandRegistry;
use App\Values\BrandConfig;
use Illuminate\Support\Facades\DB;
use InvalidArgumentException;

/** Portal #87: vorbereitete Rechnungen sind sichtbar, aber erst mit Zahlung gebucht. */
class EaInvoicePreparationApiTest extends EaBookkeepingTestCase
{
    private const URL = '/api/management/ea/invoice-preparations';

    private const INVOICE = 'P-2026-0001-0042';

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'invoice_number' => self::INVOICE,
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'amount_cents' => 11900,
            'note' => 'Rechnung vorbereitet, Zahlung offen',
        ], $overrides);
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function createPreparation(string $token, array $overrides = []): int
    {
        $response = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload($overrides))
            ->assertCreated();

        return (int) $response->json('preparation.id');
    }

    public function test_create_returns_201_and_stores_a_brand_scoped_preparation(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload())
            ->assertCreated();

        $response->assertJsonPath('preparation.invoice_number', self::INVOICE)
            ->assertJsonPath('preparation.amount_cents', 11900)
            ->assertJsonPath('preparation.paid_at', null);

        $this->assertDatabaseHas('ea_invoice_preparations', [
            'brand' => 'rp',
            'invoice_number' => self::INVOICE,
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'amount_cents' => 11900,
            'paid_at' => null,
        ]);
    }

    public function test_zero_amount_error_names_a_euro_minimum(): void
    {
        $this->expectException(InvalidArgumentException::class);
        $this->expectExceptionMessage('Der Betrag der Rechnungsvorbereitung muss mindestens 0,01 € betragen.');

        app(EaInvoicePreparationService::class)->create($this->payload(['amount_cents' => 0]));
    }

    public function test_duplicate_invoice_number_in_the_same_brand_is_rejected_with_422(): void
    {
        $token = $this->tokenFor();
        $this->createPreparation($token);

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload())
            ->assertUnprocessable()
            ->assertJsonPath('message', 'Für diese Rechnungsnummer existiert bereits eine Rechnungsvorbereitung.');

        $this->assertDatabaseCount('ea_invoice_preparations', 1);
    }

    public function test_mark_paid_creates_exactly_one_income_entry_with_the_invoice_number_as_receipt(): void
    {
        $token = $this->tokenFor();
        $id = $this->createPreparation($token);

        $response = $this->withHeaders($this->bearer($token))
            ->putJson(self::URL."/{$id}/mark-paid", ['paid_date' => '2026-06-15'])
            ->assertOk();

        $response->assertJsonPath('entry.receipt_no', self::INVOICE)
            ->assertJsonPath('entry.direction', 'income')
            ->assertJsonPath('entry.amount_cents', 11900)
            ->assertJsonPath('entry.external_id', 'invoice:'.self::INVOICE);
        $this->assertNotNull($response->json('preparation.paid_at'));
        $this->assertDatabaseCount('ea_entries', 1);
        // #118: die übernommene Rechnung trägt eine Beschreibung aus der Nr.
        $this->assertSame('Rechnung '.self::INVOICE, EaEntry::findOrFail($response->json('entry.id'))->description);

        $this->assertDatabaseHas('ea_entries', [
            'brand' => 'rp',
            'year' => 2026,
            'month' => 6,
            'day' => 15,
            'direction' => 'income',
            'amount_cents' => 11900,
            'business_amount_cents' => 11900,
            'receipt_no' => self::INVOICE,
            'external_id' => 'invoice:'.self::INVOICE,
        ]);
        $this->assertDatabaseHas('ea_invoice_preparations', [
            'id' => $id,
            'invoice_number' => self::INVOICE,
        ]);
    }

    public function test_mark_paid_books_a_manual_invoice_number_without_the_p_prefix(): void
    {
        // Portal #87: die vorbereitete Rechnung trägt die Nummer des Menschen.
        // Das P-Präfix unterscheidet nur bei Snapshot-Quellen Rechnung,
        // Lieferschein und Angebot; ein anderes Präfix darf die Zahlung nicht
        // stillschweigend ungebucht lassen.
        $token = $this->tokenFor();
        $invoice = 'RE-2026-0815';
        $id = $this->createPreparation($token, ['invoice_number' => $invoice]);

        $this->withHeaders($this->bearer($token))
            ->putJson(self::URL."/{$id}/mark-paid", ['paid_date' => '2026-06-15'])
            ->assertOk()
            ->assertJsonPath('entry.receipt_no', $invoice)
            ->assertJsonPath('entry.external_id', 'invoice:'.$invoice)
            ->assertJsonPath('entry.amount_cents', 11900);

        $this->assertDatabaseHas('ea_entries', [
            'brand' => 'rp',
            'receipt_no' => $invoice,
            'external_id' => 'invoice:'.$invoice,
            'direction' => 'income',
        ]);
    }

    public function test_second_mark_paid_is_a_noop_without_a_second_booking(): void
    {
        $token = $this->tokenFor();
        $id = $this->createPreparation($token);

        $first = $this->withHeaders($this->bearer($token))
            ->putJson(self::URL."/{$id}/mark-paid", ['paid_date' => '2026-06-15'])
            ->assertOk();
        $entryId = (int) $first->json('entry.id');
        $paidAt = EaInvoicePreparation::findOrFail($id)->paid_at;

        $second = $this->withHeaders($this->bearer($token))
            ->putJson(self::URL."/{$id}/mark-paid", ['paid_date' => '2026-07-01'])
            ->assertOk();

        $this->assertSame($entryId, (int) $second->json('entry.id'));
        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertSame(
            $paidAt?->toDateTimeString(),
            EaInvoicePreparation::findOrFail($id)->paid_at?->toDateTimeString(),
        );
    }

    public function test_paid_preparation_cannot_be_deleted(): void
    {
        $token = $this->tokenFor();
        $id = $this->createPreparation($token);

        $this->withHeaders($this->bearer($token))
            ->putJson(self::URL."/{$id}/mark-paid", ['paid_date' => '2026-06-15'])
            ->assertOk();

        $this->withHeaders($this->bearer($token))
            ->deleteJson(self::URL."/{$id}")
            ->assertUnprocessable()
            ->assertJsonPath('message', 'Eine bezahlte Rechnungsvorbereitung kann nicht gelöscht werden.');

        $this->assertDatabaseHas('ea_invoice_preparations', ['id' => $id]);
        $this->assertDatabaseCount('ea_entries', 1);
    }

    public function test_unpaid_preparation_can_be_deleted(): void
    {
        $token = $this->tokenFor();
        $id = $this->createPreparation($token);

        $this->withHeaders($this->bearer($token))
            ->deleteJson(self::URL."/{$id}")
            ->assertOk()
            ->assertJsonPath('success', true);

        $this->assertSoftDeleted('ea_invoice_preparations', ['id' => $id]);
        $this->assertNull(EaInvoicePreparation::query()->find($id));
        $this->assertSame(0, EaEntry::query()->count());
    }

    public function test_mark_paid_rejects_a_payment_date_before_the_first_booking_year_and_books_a_2026_date(): void
    {
        $token = $this->tokenFor();
        $id = $this->createPreparation($token);

        // 2025 ist ein reines Regeljahr: die Übernahme würde keine Buchung
        // erzeugen. „Bezahlt" ohne Buchung ist der stille Fehler, den die
        // Vorbereitung nicht zulassen darf.
        $this->withHeaders($this->bearer($token))
            ->putJson(self::URL."/{$id}/mark-paid", ['paid_date' => '2025-06-15'])
            ->assertUnprocessable()
            ->assertJsonPath('message', 'Das Zahlungsdatum 15.06.2025 liegt in 2025; Buchungen sind erst ab 2026 möglich.');

        $this->assertDatabaseHas('ea_invoice_preparations', ['id' => $id, 'paid_at' => null]);
        $this->assertDatabaseCount('ea_entries', 0);

        $this->withHeaders($this->bearer($token))
            ->putJson(self::URL."/{$id}/mark-paid", ['paid_date' => '2026-06-15'])
            ->assertOk()
            ->assertJsonPath('entry.receipt_no', self::INVOICE);

        $this->assertSame(1, EaEntry::query()->count());
        $this->assertNotNull(EaInvoicePreparation::findOrFail($id)->paid_at);
    }

    /** #118: eine bezahlte Rechnung trägt keine DESCRIPTION-Warnung. */
    public function test_a_paid_invoice_has_no_description_badge(): void
    {
        $token = $this->tokenFor();
        $id = $this->createPreparation($token);

        $this->withHeaders($this->bearer($token))
            ->putJson(self::URL."/{$id}/mark-paid", ['paid_date' => '2026-06-15'])
            ->assertOk();

        $entries = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/entries?year=2026&month=6')
            ->assertOk()
            ->json('entries');

        $entry = collect($entries)->firstWhere('receipt_no', self::INVOICE);
        $this->assertNotNull($entry);
        $this->assertSame('Rechnung '.self::INVOICE, $entry['description']);
        $this->assertSame('Rechnung', $entry['category']);

        $failed = array_column(array_filter(
            $entry['checks'],
            static fn (array $check): bool => ! $check['ok'],
        ), 'code');
        $this->assertNotContains('DESCRIPTION', $failed);
        $this->assertNotContains('CATEGORY', $failed);
    }

    public function test_a_duplicate_that_bypasses_the_lookup_is_answered_with_the_same_422_instead_of_a_500(): void
    {
        $token = $this->tokenFor();
        $dispatcher = EaInvoicePreparation::getEventDispatcher();

        // Der Vorab-Check ist bestanden; erst unmittelbar vor dem INSERT legt
        // ein konkurrierender Request dieselbe Nummer an. Den Wettlauf stellt
        // der `creating`-Listener deterministisch nach — der Unique-Index
        // entscheidet, nicht die Abfrage.
        $dispatcher->listen(
            'eloquent.creating: '.EaInvoicePreparation::class,
            static function (): void {
                DB::table('ea_invoice_preparations')->insert([
                    'brand' => 'rp',
                    'invoice_number' => self::INVOICE,
                    'year' => 2026,
                    'month' => 5,
                    'day' => 4,
                    'amount_cents' => 9900,
                    'created_at' => now(),
                    'updated_at' => now(),
                ]);
            },
        );

        try {
            $this->withHeaders($this->bearer($token))
                ->postJson(self::URL, $this->payload())
                ->assertUnprocessable()
                ->assertJsonPath('message', EaInvoicePreparationService::DUPLICATE_MESSAGE);
        } finally {
            $dispatcher->forget('eloquent.creating: '.EaInvoicePreparation::class);
        }
    }

    public function test_foreign_brand_preparation_is_not_visible_and_not_addressable(): void
    {
        $foreign = EaInvoicePreparation::create([
            'brand' => self::OTHER_BRAND,
            'invoice_number' => 'P-2026-0001-0099',
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'amount_cents' => 5000,
        ]);
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL)
            ->assertOk()
            ->assertJsonCount(0, 'preparations');

        $this->withHeaders($this->bearer($token))
            ->putJson(self::URL."/{$foreign->id}/mark-paid", ['paid_date' => '2026-06-15'])
            ->assertNotFound();

        $this->withHeaders($this->bearer($token))
            ->deleteJson(self::URL."/{$foreign->id}")
            ->assertNotFound();

        $this->assertDatabaseHas('ea_invoice_preparations', [
            'id' => $foreign->id,
            'paid_at' => null,
        ]);
        $this->assertSame(0, EaEntry::query()->count());
    }

    /** #265: der Altbestand einer fremden Marke darf den `rp`-Zähler nicht verschieben. */
    public function test_next_number_floor_is_isolated_per_brand(): void
    {
        $token = $this->tokenFor();
        $foreignContext = new BrandConfig(
            id: self::OTHER_BRAND,
            name: 'SRP',
            theme: 'rp',
            portalName: 'SRP',
            impressumUrl: null,
            logoPath: null,
        );

        BrandRegistry::set($foreignContext);
        EaInvoicePreparation::create([
            'brand' => self::OTHER_BRAND,
            'invoice_number' => 'R-2026-999',
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'amount_cents' => 5000,
        ]);
        BrandRegistry::set(Brand::B2B);

        try {
            // Ohne die Markenfilter im Floor würde `rp` bei 999 ansetzen.
            $this->withHeaders($this->bearer($token))
                ->getJson(self::URL.'/next-number?year=2026')
                ->assertOk()
                ->assertJsonPath('invoice_number', 'R-2026-001');

            $saved = $this->withHeaders($this->bearer($token))
                ->postJson(self::URL, $this->payload(['invoice_number' => null]))
                ->assertCreated();
            $this->assertSame('R-2026-001', $saved->json('preparation.invoice_number'));
            $this->assertDatabaseHas('ea_number_sequences', [
                'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 1,
            ]);
            $this->assertDatabaseMissing('ea_number_sequences', [
                'brand' => self::OTHER_BRAND, 'circle' => 'r', 'year' => 2026,
            ]);

            // Der Altbestand von `srp` bleibt 999 → die Vorschau steht auf 1000.
            // Der Host-Middleware-Marker wäre immer `rp`; die Marken-Vorschau
            // wird deshalb im `srp`-Kontext direkt am Dienst geprüft (gleiche
            // Logik wie der GET-Endpunkt).
            BrandRegistry::set($foreignContext);
            $this->assertSame(
                'R-2026-1000',
                app(EaInvoicePreparationService::class)->nextInvoiceNumber(2026),
            );
        } finally {
            BrandRegistry::set(Brand::B2B);
        }
    }

    /**
     * Regression: a trashed preparation still holds its number in the unique
     * index until the purge. The preview must skip it instead of suggesting a
     * number the next save would reject.
     */
    public function test_next_number_skips_a_number_held_by_a_trashed_preparation(): void
    {
        $token = $this->tokenFor();
        $created = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['invoice_number' => null]))
            ->assertCreated();
        $id = $created->json('preparation.id');
        $number = (string) $created->json('preparation.invoice_number');

        $this->withHeaders($this->bearer($token))
            ->deleteJson(self::URL."/{$id}")
            ->assertOk();
        $this->assertSoftDeleted('ea_invoice_preparations', ['id' => $id]);

        $next = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk();
        $this->assertNotSame($number, $next->json('invoice_number'));

        // The assigned number must be saveable despite the trashed row.
        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['invoice_number' => null]))
            ->assertCreated();
    }

    /** #265: die Vorschau liest nur und setzt beim Altbestand am Maximum an. */
    public function test_next_number_is_a_read_only_preview_that_continues_from_the_highest_existing_number(): void
    {
        foreach (['R-2026-347', 'R-2026-999', 'R-2026-abc', 'R-2025-900'] as $number) {
            EaInvoicePreparation::create([
                'brand' => 'rp',
                'invoice_number' => $number,
                'year' => str_starts_with($number, 'R-2025-') ? 2025 : 2026,
                'month' => 5,
                'day' => 4,
                'amount_cents' => 5000,
            ]);
        }
        $token = $this->tokenFor();

        $preview = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-1000');
        $this->assertSame('R-2026-1000', $preview->json('invoice_number'));

        // Wiederholte Vorschau reserviert nichts und schreibt keine Zeile.
        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-1000');
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);

        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2025')
            ->assertUnprocessable();
        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number')
            ->assertUnprocessable();
    }

    /** #292: die Vorschau ist ein reines peek — gleiche Nummer, kein Zähler. */
    public function test_next_number_is_a_peek_without_reservation(): void
    {
        $token = $this->tokenFor();
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);

        $first = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk();
        $second = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk();

        $this->assertSame('R-2026-001', $first->json('invoice_number'));
        $this->assertSame($first->json('invoice_number'), $second->json('invoice_number'));
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);
    }

    /** #292: die Vorschau trägt das Jahr der Rechnung, nicht das Panel-Jahr. */
    public function test_next_number_follows_the_date_year(): void
    {
        $token = $this->tokenFor();

        $first = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk();
        $second = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2027')
            ->assertOk();

        $this->assertSame('R-2026-001', $first->json('invoice_number'));
        $this->assertSame('R-2027-001', $second->json('invoice_number'));
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2027,
        ]);
    }

    public function test_create_without_number_assigns_the_previewed_number_and_advances_the_counter(): void
    {
        $token = $this->tokenFor();
        $preview = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->json('invoice_number');
        $this->assertSame('R-2026-001', $preview);

        $response = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['invoice_number' => null]))
            ->assertCreated();
        $this->assertSame($preview, $response->json('preparation.invoice_number'));
        $this->assertDatabaseHas('ea_invoice_preparations', [
            'id' => $response->json('preparation.id'),
            'brand' => 'rp',
            'invoice_number' => 'R-2026-001',
        ]);
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 1,
        ]);

        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-002');

        $second = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['invoice_number' => '']))
            ->assertCreated();
        $this->assertSame('R-2026-002', $second->json('preparation.invoice_number'));
    }

    public function test_a_previewed_number_sent_on_save_is_kept_and_raises_the_counter(): void
    {
        EaInvoicePreparation::create([
            'brand' => 'rp',
            'invoice_number' => 'R-2026-347',
            'year' => 2026,
            'month' => 5,
            'day' => 1,
            'amount_cents' => 5000,
        ]);
        $token = $this->tokenFor();
        $preview = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->json('invoice_number');
        $this->assertSame('R-2026-348', $preview);

        $response = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['invoice_number' => $preview]))
            ->assertCreated();
        $this->assertSame('R-2026-348', $response->json('preparation.invoice_number'));
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 348,
        ]);

        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-349');

        // Ein fremdes Präfix bleibt eine gültige Bestandsnummer, zählt aber
        // nicht in den `r`-Kreis (Bestandsschutz, kein Backfill).
        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['invoice_number' => 'RE-2026-0815']))
            ->assertCreated();
        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-349');
    }

    public function test_the_number_year_follows_the_invoice_date_and_not_the_panel_year(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload([
                'invoice_number' => null,
                'year' => 2027,
                'month' => 1,
                'day' => 2,
            ]))
            ->assertCreated();
        $this->assertSame('R-2027-001', $response->json('preparation.invoice_number'));

        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2027')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2027-002');
        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-001');
    }

    public function test_a_duplicate_previewed_number_keeps_answering_422_without_consuming_a_number(): void
    {
        $token = $this->tokenFor();
        $preview = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->json('invoice_number');
        $this->createPreparation($token, ['invoice_number' => $preview]);

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['invoice_number' => $preview]))
            ->assertUnprocessable()
            ->assertJsonPath('message', EaInvoicePreparationService::DUPLICATE_MESSAGE);

        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-002');
        $this->assertDatabaseCount('ea_invoice_preparations', 1);
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 1,
        ]);
    }

    public function test_an_over_long_r_suffix_is_not_treated_as_a_series_value(): void
    {
        $token = $this->tokenFor();
        $overLong = 'R-2026-'.str_repeat('9', 50);

        // Die Nummer ist als Freitext zulässig (max. 64 Zeichen), darf aber
        // weder den Zähler noch den Startwert der Reihe verschieben.
        $this->createPreparation($token, ['invoice_number' => $overLong]);

        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-001');
    }

    public function test_a_failed_save_does_not_reserve_the_previewed_number(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload([
                'invoice_number' => null,
                'amount_cents' => 0,
            ]))
            ->assertUnprocessable();

        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);
        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-001');
    }
}
