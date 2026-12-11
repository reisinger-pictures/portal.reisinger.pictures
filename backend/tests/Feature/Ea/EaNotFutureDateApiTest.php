<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\UserRole;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\Setting;
use App\Rules\NotFutureDate;
use App\Services\Ea\EaInvoiceTakeoverData;
use App\Services\Ea\EaInvoiceTakeoverService;
use App\Support\BrandRegistry;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Storage;
use InvalidArgumentException;
use Tests\Support\UsesIsolatedTempDirectory;

/**
 * Portal #404: Geschäfts- und Transaktionsdaten dürfen nicht in der Zukunft
 * liegen (`heute` erlaubt, `heute + 1` → 422 mit der einheitlichen deutschen
 * Meldung, nichts gespeichert). Bestandsdaten bleiben im Update mit
 * unverändertem Datum korrigierbar. Je Pfad ein Zukunfts- und ein Heute-Fall.
 */
class EaNotFutureDateApiTest extends EaBookkeepingTestCase
{
    use UsesIsolatedTempDirectory;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpIsolatedTempDirectory();
        // Die interne Ausgabe schreibt ein Chiffre-PDF auf die lokale Platte.
        Storage::fake('local');
    }

    protected function tearDown(): void
    {
        $this->tearDownIsolatedTempDirectory();

        parent::tearDown();
    }

    /** @return array{0: int, 1: int, 2: int} */
    private function dateParts(Carbon $date): array
    {
        return [(int) $date->format('Y'), (int) $date->format('n'), (int) $date->format('j')];
    }

    /** @return array<string, mixed> */
    private function entryPayload(array $dateParts, array $overrides = []): array
    {
        [$year, $month, $day] = $dateParts;

        return array_merge([
            'year' => $year,
            'month' => $month,
            'day' => $day,
            'direction' => 'expense',
            'kind_type' => 'Software', 'category' => 'Software',
            'description' => 'Software-Abo',
            'business_share' => 100,
            'amount_cents' => 1990,
            'receipt_no' => 'B-404-DATE',
        ], $overrides);
    }

    public function test_entry_store_rejects_a_future_booking_date(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload($this->dateParts(now()->addDay())))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('day');

        $this->assertSame(NotFutureDate::MESSAGE, $response->json('errors.day.0'));
        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_entry_store_accepts_today(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload($this->dateParts(now())))
            ->assertCreated()
            ->assertJsonPath('entry.receipt_no', 'B-404-DATE');

        $this->assertDatabaseCount('ea_entries', 1);
    }

    public function test_entry_update_rejects_moving_the_date_into_the_future(): void
    {
        $token = $this->tokenFor();
        $created = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload($this->dateParts(now())))
            ->assertCreated();
        $id = (int) $created->json('entry.id');

        $response = $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$id, $this->entryPayload($this->dateParts(now()->addDay())))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('day');

        $this->assertSame(NotFutureDate::MESSAGE, $response->json('errors.day.0'));
        $this->assertDatabaseHas('ea_entries', [
            'id' => $id,
            'year' => (int) now()->format('Y'),
            'month' => (int) now()->format('n'),
            'day' => (int) now()->format('j'),
        ]);
    }

    public function test_entry_update_keeps_an_unchanged_future_stock_date_correctable(): void
    {
        $token = $this->tokenFor();
        [$year, $month, $day] = $this->dateParts(now()->addDay());
        // Bestand aus der Zeit vor der Regel (Modell-Write umgeht die API).
        $entry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => $year, 'month' => $month, 'day' => $day,
            'direction' => 'expense', 'kind_type' => 'Software', 'category' => 'Software',
            'description' => 'Altbuchung', 'business_share' => 100,
            'amount_cents' => 1990, 'business_amount_cents' => 1990,
            'receipt_no' => 'B-404-STOCK',
        ]);

        // Gleiche Zukunftsdaten, geänderte Beschreibung: korrigierbar.
        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$entry->id, $this->entryPayload(
                [$year, $month, $day],
                ['receipt_no' => 'B-404-STOCK', 'description' => 'Korrigiert'],
            ))
            ->assertOk()
            ->assertJsonPath('entry.description', 'Korrigiert');

        // Ein anderes Zukunftsdatum ist eine neue Schreibabsicht: 422.
        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$entry->id, $this->entryPayload(
                $this->dateParts(now()->addDays(2)),
                ['receipt_no' => 'B-404-STOCK'],
            ))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('day');
    }

    public function test_entry_store_rejects_an_impossible_calendar_date(): void
    {
        $token = $this->tokenFor();

        // #455: der 30. Februar existiert nie — die API lehnt ihn ab, statt
        // ihn nur numerisch (Tag ≤ 31) durchzuwinken.
        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload([(int) now()->format('Y'), 2, 30]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('day');

        $this->assertSame(NotFutureDate::CALENDAR_MESSAGE, $response->json('errors.day.0'));
        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_entry_store_accepts_a_valid_leap_day(): void
    {
        $token = $this->tokenFor();
        $this->travelTo('2028-03-01 09:00:00');

        // #455: der 29. Februar eines Schaltjahrs bleibt gültig.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload([2028, 2, 29]))
            ->assertCreated()
            ->assertJsonPath('entry.day', 29);

        $this->assertDatabaseCount('ea_entries', 1);
    }

    public function test_csv_import_reports_a_future_row_and_creates_no_entry_for_it(): void
    {
        $token = $this->tokenFor();
        $future = now()->addDay()->format('d.m.Y');
        $today = now()->format('d.m.Y');
        $csv = implode("\n", [
            'Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            "{$future};Ausgabe;Software;Zukunft;100,00;100;B-404-FUTURE",
            "{$today};Ausgabe;Software;Heute;100,00;100;B-404-TODAY",
        ]);

        $response = $this->withHeaders(array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']))
            ->post('/api/management/ea/entries/import', [
                'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
                'year' => (int) now()->format('Y'),
            ]);

        $response->assertOk()
            ->assertJsonPath('created', 1)
            ->assertJsonPath('skipped', 1);
        $this->assertSame(2, (int) $response->json('errors.0.line'));
        $this->assertStringContainsString(NotFutureDate::MESSAGE, (string) $response->json('errors.0.message'));
        $this->assertDatabaseHas('ea_entries', ['receipt_no' => 'B-404-TODAY']);
        $this->assertDatabaseMissing('ea_entries', ['receipt_no' => 'B-404-FUTURE']);
        $this->assertDatabaseCount('ea_entries', 1);
    }

    /** @return array<string, mixed> */
    private function interneAusgabePayload(array $dateParts): array
    {
        [$year, $month, $day] = $dateParts;

        return [
            'year' => $year, 'month' => $month, 'day' => $day,
            'description' => 'Porto ohne Fremdbeleg',
            'amount_cents' => 350, 'business_share' => 100,
        ];
    }

    public function test_interne_ausgabe_rejects_a_future_date_and_accepts_today(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', $this->interneAusgabePayload($this->dateParts(now()->addDay())))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('day');

        $this->assertSame(NotFutureDate::MESSAGE, $response->json('errors.day.0'));
        $this->assertDatabaseCount('ea_entries', 0);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', $this->interneAusgabePayload($this->dateParts(now())))
            ->assertCreated();
        $this->assertDatabaseCount('ea_entries', 1);
    }

    /** @return array<string, mixed> */
    private function preparationPayload(array $dateParts): array
    {
        [$year, $month, $day] = $dateParts;

        return [
            'invoice_number' => 'P-404-001',
            'year' => $year, 'month' => $month, 'day' => $day,
            'amount_cents' => 11900,
        ];
    }

    public function test_invoice_preparation_rejects_a_future_invoice_date_and_accepts_today(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/invoice-preparations', $this->preparationPayload($this->dateParts(now()->addDay())))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('day');

        $this->assertSame(NotFutureDate::MESSAGE, $response->json('errors.day.0'));
        $this->assertDatabaseCount('ea_invoice_preparations', 0);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/invoice-preparations', $this->preparationPayload($this->dateParts(now())))
            ->assertCreated();
        $this->assertDatabaseCount('ea_invoice_preparations', 1);
    }

    public function test_mark_paid_rejects_a_future_payment_date_and_accepts_today(): void
    {
        $token = $this->tokenFor();
        $created = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/invoice-preparations', $this->preparationPayload($this->dateParts(now())))
            ->assertCreated();
        $id = (int) $created->json('preparation.id');

        $response = $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/invoice-preparations/{$id}/mark-paid", [
                'paid_date' => now()->addDay()->toDateString(),
            ])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('paid_date');

        $this->assertSame(NotFutureDate::MESSAGE, $response->json('errors.paid_date.0'));
        $this->assertNull(EaInvoicePreparation::findOrFail($id)->paid_at);
        $this->assertDatabaseCount('ea_entries', 0);

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/invoice-preparations/{$id}/mark-paid", [
                'paid_date' => now()->toDateString(),
            ])
            ->assertOk();
        $this->assertDatabaseCount('ea_entries', 1);
    }

    /** @return array<string, mixed> */
    private function leistungstauschPayload(array $dateParts): array
    {
        [$year, $month, $day] = $dateParts;

        return [
            'year' => $year, 'month' => $month, 'day' => $day,
            'description' => 'Tausch Fotoshooting gegen Webdesign',
            'receipt_no' => 'LT-404-001',
            'income' => ['type' => 'Leistungstausch', 'amount_cents' => 10000, 'business_share' => 100],
            'expense' => ['type' => 'Leistungstausch', 'amount_cents' => 7000, 'business_share' => 60],
        ];
    }

    public function test_leistungstausch_rejects_a_future_date_and_accepts_today(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/leistungstausch', $this->leistungstauschPayload($this->dateParts(now()->addDay())))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('day');

        $this->assertSame(NotFutureDate::MESSAGE, $response->json('errors.day.0'));
        $this->assertDatabaseCount('ea_entries', 0);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/leistungstausch', $this->leistungstauschPayload($this->dateParts(now())))
            ->assertCreated();
        $this->assertDatabaseCount('ea_entries', 2);
    }

    /** @return array<string, mixed> */
    private function warehousePayload(array $dateParts): array
    {
        [$year, $month, $day] = $dateParts;

        return [
            'year' => $year, 'month' => $month, 'day' => $day,
            'description' => 'Druckerpapier',
            'supplier' => 'Bürobedarf GmbH',
            'amount_cents' => 1250,
            'receipt_no' => 'WE-404-001',
            'expense_kind' => 'Wareneinkäufe',
        ];
    }

    public function test_warehouse_entry_rejects_a_future_date_and_accepts_today(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->warehousePayload($this->dateParts(now()->addDay())))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('day');

        $this->assertSame(NotFutureDate::MESSAGE, $response->json('errors.day.0'));
        $this->assertDatabaseCount('ea_warehouse_entries', 0);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->warehousePayload($this->dateParts(now())))
            ->assertCreated();
        $this->assertDatabaseCount('ea_warehouse_entries', 1);
    }

    public function test_hour_rejects_a_future_date_and_accepts_today(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', [
                'date' => now()->addDay()->toDateString(), 'time' => '09:15', 'minutes' => 90,
            ])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('date');

        $this->assertSame(NotFutureDate::MESSAGE, $response->json('errors.date.0'));
        $this->assertDatabaseCount('ea_hours', 0);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', [
                'date' => now()->toDateString(), 'time' => '09:15', 'minutes' => 90,
            ])
            ->assertCreated();
        $this->assertDatabaseCount('ea_hours', 1);
    }

    /** @return array<string, mixed> */
    private function manualInvoicePayload(string $date): array
    {
        return [
            'invoice_number' => 'R-404-001',
            'date' => $date,
            'due_date' => 'Zahlbar sofort.',
            'type' => 'invoice',
            'customer_name' => 'Test Customer',
            'items' => [['type' => 'item', 'description' => 'Service A', 'qty' => 1, 'price' => 1000]],
        ];
    }

    public function test_manual_invoice_rejects_a_future_invoice_date_and_accepts_today(): void
    {
        // Stammdaten wie in ManualDocumentTest, damit das Heute-PDF entsteht.
        Setting::updateOrCreate(['key' => 'bank_holder', 'brand' => 'rp'], ['value' => 'Test Holder']);
        Setting::updateOrCreate(['key' => 'bank_iban', 'brand' => 'rp'], ['value' => 'AT123456789']);
        Setting::updateOrCreate(['key' => 'bank_bic', 'brand' => 'rp'], ['value' => 'TESTAT11']);
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/invoices/manual', $this->manualInvoicePayload(now()->addDay()->toDateString()))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('date');

        $this->assertSame(NotFutureDate::MESSAGE, $response->json('errors.date.0'));

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/invoices/manual', $this->manualInvoicePayload(now()->toDateString()))
            ->assertOk()
            ->assertHeader('Content-Type', 'application/pdf');
    }

    public function test_invoice_takeover_rejects_a_future_date_and_accepts_today(): void
    {
        $service = app(EaInvoiceTakeoverService::class);

        foreach ([now()->addDay(), now()] as $index => $date) {
            $data = new EaInvoiceTakeoverData(
                externalId: 'invoice:P-404-00'.$index,
                source: EaInvoiceTakeoverData::SOURCE_ORDER_INVOICE,
                invoiceNumber: 'P-404-00'.$index,
                amountCents: 12345,
                year: (int) $date->format('Y'),
                month: (int) $date->format('n'),
                day: (int) $date->format('j'),
                brand: 'rp',
                optedOut: false,
            );

            if ($index === 0) {
                try {
                    $service->takeover($data);
                    $this->fail('Eine Zukunftsbuchung wurde nicht abgewiesen.');
                } catch (InvalidArgumentException $exception) {
                    $this->assertSame(NotFutureDate::MESSAGE, $exception->getMessage());
                }
                $this->assertDatabaseCount('ea_entries', 0);
            } else {
                $this->assertNotNull($service->takeover($data));
                $this->assertDatabaseCount('ea_entries', 1);
            }
        }
    }
}
