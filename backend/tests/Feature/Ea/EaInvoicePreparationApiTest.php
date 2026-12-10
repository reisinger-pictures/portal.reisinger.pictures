<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\Brand;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Services\Ea\EaInvoicePreparationService;
use App\Support\BrandRegistry;
use App\Values\BrandConfig;
use InvalidArgumentException;

/**
 * Portal #87/#384: vorbereitete Rechnungen sind sichtbar, aber erst mit
 * Zahlung gebucht. Sie entstehen ohne Nummer (`R-…` vergibt die
 * Abschlussvorbereitung); ein mitgelieferter Wert wird verworfen.
 */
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

    private function document(string $brand, string $suffix): EaDocument
    {
        return EaDocument::create([
            'brand' => $brand,
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'INVOICE-DOC-'.$suffix,
            'original_name' => 'invoice-'.$suffix.'.pdf',
            'storage_path' => 'ea/'.$brand.'/invoice-'.$suffix.'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 12,
            'sha256' => hash('sha256', $suffix),
            'status' => 'uploaded',
        ]);
    }

    public function test_create_returns_201_and_stores_a_brand_scoped_preparation(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload())
            ->assertCreated();

        // #384: die mitgelieferte Nummer wird verworfen; die Vorbereitung
        // entsteht ohne Nummer und ohne Zählerverbrauch.
        $response->assertJsonPath('preparation.invoice_number', null)
            ->assertJsonPath('preparation.amount_cents', 11900)
            ->assertJsonPath('preparation.paid_at', null);

        $this->assertDatabaseHas('ea_invoice_preparations', [
            'brand' => 'rp',
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'amount_cents' => 11900,
            'paid_at' => null,
        ]);
        $this->assertNull(EaInvoicePreparation::forCurrentBrand()->firstOrFail()->invoice_number);
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);
    }

    public function test_create_persists_an_existing_document_link_without_booking(): void
    {
        $token = $this->tokenFor();
        $document = $this->document(BrandRegistry::currentId(), 'OWN');

        $response = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['document_id' => $document->id]))
            ->assertCreated()
            ->assertJsonPath('preparation.document_id', $document->id);
        $preparationId = (int) $response->json('preparation.id');

        $this->assertDatabaseHas('ea_invoice_preparations', [
            'id' => $preparationId,
            'brand' => BrandRegistry::currentId(),
            'document_id' => $document->id,
            'paid_at' => null,
        ]);
        $this->assertDatabaseCount('ea_entries', 0);

        $listed = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL)
            ->assertOk()
            ->json('preparations');
        $this->assertSame($document->id, $listed[0]['document_id']);
    }

    public function test_create_rejects_a_foreign_brands_document_without_a_preparation(): void
    {
        $token = $this->tokenFor();
        $document = $this->document(self::OTHER_BRAND, 'FOREIGN');

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['document_id' => $document->id]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('document_id');

        $this->assertDatabaseCount('ea_invoice_preparations', 0);
        $this->assertDatabaseHas('ea_documents', [
            'id' => $document->id,
            'brand' => self::OTHER_BRAND,
        ]);
    }

    public function test_zero_amount_error_names_a_euro_minimum(): void
    {
        $this->expectException(InvalidArgumentException::class);
        $this->expectExceptionMessage('Der Betrag der Rechnungsvorbereitung muss mindestens 0,01 € betragen.');

        app(EaInvoicePreparationService::class)->create($this->payload(['amount_cents' => 0]));
    }

    public function test_two_preparations_with_the_same_supplied_number_coexist_without_a_number(): void
    {
        $token = $this->tokenFor();
        $first = $this->createPreparation($token);
        $second = $this->createPreparation($token);

        // #384: beide entstehen ohne Nummer (mehrere NULL im Unique-Index);
        // die Vorbereitung vergibt unterscheidbare Seriennummern.
        $this->assertNull(EaInvoicePreparation::findOrFail($first)->invoice_number);
        $this->assertNull(EaInvoicePreparation::findOrFail($second)->invoice_number);
        $this->assertDatabaseCount('ea_invoice_preparations', 2);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.r', 2);

        $this->assertSame('R-2026-001', EaInvoicePreparation::findOrFail($first)->invoice_number);
        $this->assertSame('R-2026-002', EaInvoicePreparation::findOrFail($second)->invoice_number);

        // Zweite Vorbereitung: idempotent, kein Zählerverbrauch.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.r', 0);
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 2,
        ]);
    }

    public function test_mark_paid_creates_exactly_one_income_entry_with_the_invoice_number_as_receipt(): void
    {
        $token = $this->tokenFor();
        $id = $this->createPreparation($token);

        $response = $this->withHeaders($this->bearer($token))
            ->putJson(self::URL."/{$id}/mark-paid", ['paid_date' => '2026-06-15'])
            ->assertOk();

        // #384: Buchung ohne Nummer, stabiler Schlüssel aus der Vorbereitungs-ID.
        $response->assertJsonPath('entry.receipt_no', null)
            ->assertJsonPath('entry.direction', 'income')
            ->assertJsonPath('entry.amount_cents', 11900)
            ->assertJsonPath('entry.external_id', 'invoice-preparation:'.$id);
        $this->assertNotNull($response->json('preparation.paid_at'));
        $this->assertDatabaseCount('ea_entries', 1);
        $entryId = (int) $response->json('entry.id');
        $this->assertSame('Rechnung', EaEntry::findOrFail($entryId)->description);

        $this->assertDatabaseHas('ea_entries', [
            'brand' => 'rp',
            'year' => 2026,
            'month' => 6,
            'day' => 15,
            'direction' => 'income',
            'amount_cents' => 11900,
            'business_amount_cents' => 11900,
            'external_id' => 'invoice-preparation:'.$id,
        ]);
        $this->assertNull(EaInvoicePreparation::findOrFail($id)->invoice_number);

        // Die Abschlussvorbereitung zieht die `R-`Nummer an beiden Zeilen nach.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.r', 1);

        $this->assertSame('R-2026-001', EaInvoicePreparation::findOrFail($id)->invoice_number);
        $entry = EaEntry::findOrFail($entryId);
        $this->assertSame('R-2026-001', $entry->receipt_no);
        $this->assertSame('invoice-preparation:'.$id, $entry->external_id);
    }

    public function test_mark_paid_books_a_manual_invoice_without_a_number(): void
    {
        // Portal #87/#384: eine manuell vorbereitete Rechnung wird auch ohne
        // Nummer gebucht — ein mitgeliefertes Fremdpräfix (`RE-…`) wird beim
        // Anlegen verworfen und die Zahlung nie stillschweigend ungebucht
        // gelassen. Die `R-`Nummer zieht die Vorbereitung nach.
        $token = $this->tokenFor();
        $id = $this->createPreparation($token, ['invoice_number' => 'RE-2026-0815']);

        $this->withHeaders($this->bearer($token))
            ->putJson(self::URL."/{$id}/mark-paid", ['paid_date' => '2026-06-15'])
            ->assertOk()
            ->assertJsonPath('entry.receipt_no', null)
            ->assertJsonPath('entry.external_id', 'invoice-preparation:'.$id)
            ->assertJsonPath('entry.amount_cents', 11900);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.r', 1);

        $this->assertDatabaseHas('ea_entries', [
            'brand' => 'rp',
            'receipt_no' => 'R-2026-001',
            'external_id' => 'invoice-preparation:'.$id,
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

    /**
     * #384 cross-prefix contract: a pre-#384 preparation was booked under
     * `invoice:<nummer>`; a repeated mark-paid must find that legacy row
     * byte-identically (EaInvoicePreparationService::findEntry fallback)
     * instead of booking a second row under `invoice-preparation:<id>`.
     */
    public function test_second_mark_paid_finds_a_legacy_invoice_booking_byte_identically(): void
    {
        $token = $this->tokenFor();
        $legacy = EaInvoicePreparation::create([
            'brand' => 'rp',
            'invoice_number' => 'R-2026-347',
            'year' => 2026,
            'month' => 5,
            'day' => 1,
            'amount_cents' => 11900,
            'paid_at' => '2026-06-15 00:00:00',
        ]);
        $entry = EaEntry::create([
            'brand' => 'rp',
            'year' => 2026,
            'month' => 6,
            'day' => 15,
            'direction' => 'income',
            'kind_type' => 'Dienstleistung',
            'category' => 'Rechnung',
            'e1a_code' => '9040',
            'business_share' => 100,
            'amount_cents' => 11900,
            'business_amount_cents' => 11900,
            'receipt_no' => 'R-2026-347',
            'description' => 'Rechnung',
            'external_id' => 'invoice:R-2026-347',
        ]);
        $paidAt = $legacy->paid_at?->toDateTimeString();
        $this->assertNotNull($paidAt);

        $response = $this->withHeaders($this->bearer($token))
            ->putJson(self::URL."/{$legacy->id}/mark-paid", ['paid_date' => '2026-07-01'])
            ->assertOk();

        $response->assertJsonPath('entry.id', $entry->id)
            ->assertJsonPath('entry.external_id', 'invoice:R-2026-347')
            ->assertJsonPath('entry.receipt_no', 'R-2026-347');
        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertDatabaseMissing('ea_entries', [
            'external_id' => 'invoice-preparation:'.$legacy->id,
        ]);
        $this->assertSame($paidAt, $legacy->fresh()->paid_at?->toDateTimeString());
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
            ->assertJsonPath('entry.receipt_no', null)
            ->assertJsonPath('entry.external_id', 'invoice-preparation:'.$id);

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

        $entry = collect($entries)->firstWhere('external_id', 'invoice-preparation:'.$id);
        $this->assertNotNull($entry);
        // #384: die Buchung entsteht ohne Nummer; die Beschreibung ist die
        // neutrale Form, die Nummer zieht die Vorbereitung an `receipt_no`.
        $this->assertNull($entry['receipt_no']);
        $this->assertSame('Rechnung', $entry['description']);
        $this->assertSame('Rechnung', $entry['category']);

        $failed = array_column(array_filter(
            $entry['checks'],
            static fn (array $check): bool => ! $check['ok'],
        ), 'code');
        $this->assertNotContains('DESCRIPTION', $failed);
        $this->assertNotContains('CATEGORY', $failed);
    }

    public function test_an_existing_number_stays_byte_identical_and_raises_the_floor(): void
    {
        $token = $this->tokenFor();
        // Altbestand (vor #384 angelegt): die Nummer bleibt unverändert und
        // hebt den Zähler über `raiseTo`, statt selbst eine neue zu erhalten.
        $legacy = EaInvoicePreparation::create([
            'brand' => 'rp',
            'invoice_number' => 'R-2026-347',
            'year' => 2026,
            'month' => 5,
            'day' => 1,
            'amount_cents' => 5000,
        ]);
        $id = $this->createPreparation($token);
        $this->assertNull(EaInvoicePreparation::findOrFail($id)->invoice_number);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.r', 1);

        $this->assertSame('R-2026-347', $legacy->fresh()->invoice_number);
        $this->assertSame('R-2026-348', EaInvoicePreparation::findOrFail($id)->invoice_number);
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 348,
        ]);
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
            // #384: Vorschau bleibt `R-2026-001`, die Zeile entsteht ohne
            // Nummer; erst die Vorbereitung vergibt sie im `rp`-Kreis.
            $this->assertNull($saved->json('preparation.invoice_number'));
            $this->assertDatabaseMissing('ea_number_sequences', [
                'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
            ]);
            $this->assertDatabaseMissing('ea_number_sequences', [
                'brand' => self::OTHER_BRAND, 'circle' => 'r', 'year' => 2026,
            ]);

            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
                ->assertOk()->assertJsonPath('prepared.r', 1);
            $this->assertSame('R-2026-001', EaInvoicePreparation::findOrFail((int) $saved->json('preparation.id'))->invoice_number);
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
        // Altbestand mit Nummer, dann gelöscht: die Nummer hält den
        // Unique-Index bis zum Purge, Vorschau und Vorbereitung überspringen sie.
        $legacy = EaInvoicePreparation::create([
            'brand' => 'rp',
            'invoice_number' => 'R-2026-001',
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'amount_cents' => 9900,
        ]);
        $legacy->delete();
        $this->assertSoftDeleted('ea_invoice_preparations', ['id' => $legacy->id]);

        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-002');

        $created = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['invoice_number' => null]))
            ->assertCreated();
        $this->assertNull($created->json('preparation.invoice_number'));

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.r', 1);
        $this->assertSame('R-2026-002', EaInvoicePreparation::findOrFail((int) $created->json('preparation.id'))->invoice_number);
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

    public function test_create_without_number_assigns_no_number_until_the_preparation(): void
    {
        $token = $this->tokenFor();
        $preview = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->json('invoice_number');
        $this->assertSame('R-2026-001', $preview);

        // #384: Anlegen reserviert und vergibt nichts; die Vorschau bleibt gleich.
        $response = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['invoice_number' => null]))
            ->assertCreated();
        $this->assertNull($response->json('preparation.invoice_number'));
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);
        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-001');

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.r', 1);
        $this->assertSame('R-2026-001', EaInvoicePreparation::findOrFail((int) $response->json('preparation.id'))->invoice_number);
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
        $this->assertNull($second->json('preparation.invoice_number'));

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.r', 1);
        $this->assertSame('R-2026-002', EaInvoicePreparation::findOrFail((int) $second->json('preparation.id'))->invoice_number);
    }

    public function test_a_previewed_number_sent_on_save_is_discarded_until_the_preparation(): void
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

        // #384: auch die mitgesendete Vorschau-Nummer wird beim Anlegen
        // verworfen; die Vorbereitung vergibt sie (mit Floor 347) neu.
        $response = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['invoice_number' => $preview]))
            ->assertCreated();
        $this->assertNull($response->json('preparation.invoice_number'));
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.r', 1);
        $this->assertSame('R-2026-348', EaInvoicePreparation::findOrFail((int) $response->json('preparation.id'))->invoice_number);
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 348,
        ]);

        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-349');

        // Ein fremdes Präfix zählt nicht in den `r`-Kreis: die Zeile entsteht
        // ohne Nummer und erhält in der Vorbereitung die nächste Seriennummer.
        $foreign = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload(['invoice_number' => 'RE-2026-0815']))
            ->assertCreated();
        $this->assertNull($foreign->json('preparation.invoice_number'));
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.r', 1);
        $this->assertSame('R-2026-349', EaInvoicePreparation::findOrFail((int) $foreign->json('preparation.id'))->invoice_number);
    }

    public function test_the_number_year_follows_the_invoice_date_and_not_the_panel_year(): void
    {
        // #404: das Rechnungsdatum (2027-01-02) darf nur mit einem
        // eingefrorenen „heute“ im Jahr 2027 gebucht werden.
        $this->travelTo('2027-01-02 09:00:00');
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, $this->payload([
                'invoice_number' => null,
                'year' => 2027,
                'month' => 1,
                'day' => 2,
            ]))
            ->assertCreated();
        $this->assertNull($response->json('preparation.invoice_number'));

        // Die Vorschau folgt weiter dem Rechnungsjahr; die Vergabe von
        // `R-2027-001` erfolgt erst in der Vorbereitung dieses Jahrs.
        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2027')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2027-001');

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2027])
            ->assertOk()->assertJsonPath('prepared.r', 1);
        $this->assertSame('R-2027-001', EaInvoicePreparation::findOrFail((int) $response->json('preparation.id'))->invoice_number);

        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2027')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2027-002');
        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-001');
    }

    public function test_the_same_previewed_number_sent_twice_gets_distinct_series_numbers(): void
    {
        $token = $this->tokenFor();
        $preview = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->json('invoice_number');
        $first = $this->createPreparation($token, ['invoice_number' => $preview]);
        $second = $this->createPreparation($token, ['invoice_number' => $preview]);

        // #384: kein 422 mehr — beide Zeilen entstehen ohne Nummer und die
        // Vorbereitung vergibt unterscheidbare Nummern.
        $this->assertDatabaseCount('ea_invoice_preparations', 2);
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.r', 2);
        $this->assertSame('R-2026-001', EaInvoicePreparation::findOrFail($first)->invoice_number);
        $this->assertSame('R-2026-002', EaInvoicePreparation::findOrFail($second)->invoice_number);
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 2,
        ]);
    }

    public function test_an_over_long_r_suffix_is_not_treated_as_a_series_value(): void
    {
        $token = $this->tokenFor();
        $overLong = 'R-2026-'.str_repeat('9', 50);

        // Altbestand mit einer absurd langen Ziffernkette: die Nummer ist
        // als Freitext zulässig (max. 64 Zeichen), darf aber weder den
        // Zähler noch den Startwert der Reihe verschieben.
        EaInvoicePreparation::create([
            'brand' => 'rp',
            'invoice_number' => $overLong,
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'amount_cents' => 5000,
        ]);
        $this->createPreparation($token, ['invoice_number' => $overLong]);

        $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-001');

        // Auch die Vorbereitung überspringt die überlange Kette nicht als
        // Serienglied: die neue Zeile erhält die erste echte Nummer.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.r', 1);
        $numbers = EaInvoicePreparation::forCurrentBrand()->orderBy('id')
            ->pluck('invoice_number')->all();
        $this->assertSame([$overLong, 'R-2026-001'], $numbers);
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
