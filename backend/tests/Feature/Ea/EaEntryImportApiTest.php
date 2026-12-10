<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Support\BrandRegistry;
use Illuminate\Http\UploadedFile;
use Illuminate\Testing\TestResponse;

/** Portal #31 — CSV-Import mit deutscher Kopfzeile und Zeilenfehlern. */
class EaEntryImportApiTest extends EaBookkeepingTestCase
{
    /**
     * @return array<string, string>
     */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    public function test_import_creates_only_valid_rows_and_reports_skipped_lines(): void
    {
        $token = $this->tokenFor();
        $csv = implode("\n", [
            'Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            '05.05.2026;Einnahme;Dienstleistung;Honorar;1.200,50;100;R-1',
            '06.05.2026;Ausgabe;Software;Abo;19,90;50;R-2',
            '07.05.2026;Ausgabe;Software;Falscher Anteil;10,00;33;R-3',
            '08.05.2026;Einnahme;Dienstleistung;Kein Betrag;abc;100;R-4',
        ]);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ]);

        $response->assertOk()
            ->assertJsonPath('created', 2)
            ->assertJsonPath('skipped', 2);
        $this->assertCount(2, $response->json('errors'));
        $this->assertSame([4, 5], array_column($response->json('errors'), 'line'));
        $this->assertNotEmpty($response->json('errors.0.message'));

        $entries = EaEntry::forCurrentBrand()->orderBy('id')->get();
        $this->assertCount(2, $entries);
        $this->assertSame('income', $entries[0]->direction);
        $this->assertSame(120050, (int) $entries[0]->amount_cents);
        $this->assertSame(120050, (int) $entries[0]->business_amount_cents);
        $this->assertSame('expense', $entries[1]->direction);
        $this->assertSame(1990, (int) $entries[1]->amount_cents);
        $this->assertSame(995, (int) $entries[1]->business_amount_cents);
        $this->assertSame('R-2', $entries[1]->receipt_no);
        $this->assertDatabaseHas('ea_entries', [
            'id' => $entries[0]->id, 'brand' => BrandRegistry::currentId(),
        ]);
        $this->assertDatabaseCount('ea_entries', 2);
    }

    public function test_import_accepts_comma_separated_files_and_uses_request_defaults(): void
    {
        $token = $this->tokenFor();
        $csv = implode("\n", [
            'Datum,Art,Kategorie,Beschreibung,Betrag,Betriebsanteil,Belegnummer',
            '10.04.2026,Ausgabe,Büromaterialien,Papier,"1.234,56",100,B-1',
            '11.04.2026,Einnahme,Dienstleistung,Honorar,"20,00",0,B-2',
        ]);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', "\xEF\xBB\xBF".$csv),
            'year' => 2026,
        ]);

        $response->assertOk()
            ->assertJsonPath('created', 2)
            ->assertJsonPath('skipped', 0);
        $this->assertSame(123456, (int) EaEntry::forCurrentBrand()->orderBy('id')->first()->amount_cents);
        $this->assertSame(4, (int) EaEntry::forCurrentBrand()->orderBy('id')->first()->month);
        $this->assertSame(0, (int) EaEntry::forCurrentBrand()->orderByDesc('id')->first()->business_amount_cents);
    }

    public function test_import_rejects_unknown_year_and_non_csv_files(): void
    {
        $token = $this->tokenFor();
        $csv = "Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil\n05.05.2025;Einnahme;Art;Text;10,00;100";

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2025,
        ])->assertUnprocessable()->assertJsonValidationErrors('year');

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->create('script.pdf', 1, 'application/pdf'),
            'year' => 2026,
        ])->assertUnprocessable()->assertJsonValidationErrors('file');

        $this->assertDatabaseCount('ea_entries', 0);
    }

    /**
     * D-136: der Import ist nach dem Abschluss weiterhin möglich. Er macht den
     * Monat automatisch dirty statt mit 422 abzubrechen. Ohne wirksamen
     * Nachweis (hier: signierte Monats-PDF) gibt es keinen Audit — der Guard
     * markiert nur abgeschlossene Monate mit Nachweis.
     */
    public function test_import_into_a_closed_month_is_allowed_and_marks_it_dirty(): void
    {
        $token = $this->tokenFor();
        $this->signedMonthlyPdf(2026, 5);
        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $csv = implode("\n", [
            'Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            '05.05.2026;Einnahme;Dienstleistung;Honorar;10,00;100;R-LOCK',
        ]);

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ])
            ->assertOk()
            ->assertJsonPath('created', 1)
            ->assertJsonPath('skipped', 0);

        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertSame('open', (string) EaMonthlyReport::forCurrentBrand()
            ->where('year', 2026)->where('month', 5)->firstOrFail()->status);
        $dirtied = EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->firstOrFail();
        $this->assertContains(['year' => 2026, 'month' => 5], $dirtied->payload['affected_months']);
    }

    /**
     * #392-F5: ohne Request-Monat zählt der Zeilen-Monat. Der Import markiert
     * ihn selbst als dirty; ein reiner Duplikat-Replay erzeugt keinen
     * zweiten Dirty-Audit.
     */
    public function test_import_without_a_request_month_marks_the_row_month_dirty(): void
    {
        $token = $this->tokenFor();
        $this->signedMonthlyPdf(2026, 5);
        $report = EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $csv = implode("\n", [
            'Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            '05.05.2026;Einnahme;Dienstleistung;Honorar;10,00;100;R-ROW',
        ]);

        $import = fn (): TestResponse => $this->withHeaders($this->uploadHeaders($token))
            ->post('/api/management/ea/entries/import', [
                'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
                'year' => 2026,
            ])
            ->assertOk();

        $import()->assertJsonPath('created', 1)->assertJsonPath('skipped', 0);

        $this->assertSame('open', (string) $report->fresh()->status);
        $dirtied = EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->firstOrFail();
        $this->assertContains(['year' => 2026, 'month' => 5], $dirtied->payload['affected_months']);

        // Derselbe Import noch einmal: nur Duplikate, kein neuer Audit.
        $import()->assertJsonPath('created', 0)->assertJsonPath('duplicates', 1);
        $this->assertSame(1, EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->count());
    }

    public function test_import_is_brand_scoped(): void
    {
        $token = $this->tokenFor();
        $csv = "Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer\n05.05.2026;Einnahme;Dienstleistung;Text;10,00;100;B-1";

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
        ])->assertOk()->assertJsonPath('created', 1);

        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(0, EaEntry::where('brand', self::OTHER_BRAND)->count());
    }

    public function test_importing_the_same_file_twice_creates_nothing_the_second_time(): void
    {
        $token = $this->tokenFor();
        $csv = implode("\n", [
            'Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            '05.05.2026;Einnahme;Dienstleistung;Honorar;1.200,50;100;R-1',
        ]);

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ])->assertOk()
            ->assertJsonPath('created', 1)
            ->assertJsonPath('skipped', 0)
            ->assertJsonPath('duplicates', 0);

        $second = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ]);

        $second->assertOk()
            ->assertJsonPath('created', 0)
            ->assertJsonPath('skipped', 1)
            ->assertJsonPath('duplicates', 1)
            ->assertJsonPath('errors', []);

        $this->assertSame(2, $second->json('duplicate_rows.0.line'));
        $this->assertSame('R-1', $second->json('duplicate_rows.0.receipt_no'));
        $this->assertNotEmpty($second->json('duplicate_rows.0.message'));
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertDatabaseCount('ea_entries', 1);
    }

    public function test_duplicate_row_inside_one_file_creates_exactly_one_booking(): void
    {
        $token = $this->tokenFor();
        $csv = implode("\n", [
            'Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            '05.05.2026;Ausgabe;Software;Abo;19,90;100;R-2',
            '05.05.2026;Ausgabe;Software;Abo erneut;19,90;100;R-2',
        ]);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ]);

        $response->assertOk()
            ->assertJsonPath('created', 1)
            ->assertJsonPath('skipped', 1)
            ->assertJsonPath('duplicates', 1)
            ->assertJsonPath('duplicate_rows.0.line', 3);

        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertDatabaseCount('ea_entries', 1);
    }

    public function test_same_receipt_with_another_amount_or_direction_is_not_dropped(): void
    {
        $token = $this->tokenFor();
        $csv = implode("\n", [
            'Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            '05.05.2026;Ausgabe;Software;Abo;19,90;100;R-3',
            '05.05.2026;Ausgabe;Software;Abo korrigiert;21,90;100;R-3',
            '05.05.2026;Einnahme;Dienstleistung;Gutschrift;19,90;100;R-3',
        ]);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ]);

        $response->assertOk()
            ->assertJsonPath('created', 3)
            ->assertJsonPath('skipped', 0)
            ->assertJsonPath('duplicates', 0)
            ->assertJsonPath('duplicate_rows', []);

        $this->assertSame(3, EaEntry::forCurrentBrand()->count());
    }

    public function test_same_receipt_with_another_day_kind_or_business_share_is_not_dropped(): void
    {
        $token = $this->tokenFor();
        $csv = implode("\n", [
            'Datum;Art;Leistung;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            // Grundzeile
            '05.05.2026;Ausgabe;Rohstoffe;Position A;10,00;100;R-10',
            // andere Art (kind_type), sonst gleich
            '05.05.2026;Ausgabe;Wareneinkäufe;Position B;10,00;100;R-10',
            // anderer Tag, sonst gleich
            '06.05.2026;Ausgabe;Rohstoffe;Position C;10,00;100;R-10',
            // anderer Betriebsanteil, sonst gleich
            '05.05.2026;Ausgabe;Rohstoffe;Position D;10,00;50;R-10',
            // exakte Wiederholung der Grundzeile → Duplikat
            '05.05.2026;Ausgabe;Rohstoffe;Position A erneut;10,00;100;R-10',
        ]);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ]);

        $response->assertOk()
            ->assertJsonPath('created', 4)
            ->assertJsonPath('skipped', 1)
            ->assertJsonPath('duplicates', 1)
            ->assertJsonPath('duplicate_rows.0.line', 6);

        $entries = EaEntry::forCurrentBrand()->orderBy('id')->get();
        $this->assertCount(4, $entries);
        $this->assertSame([5, 5, 6, 5], $entries->map(static fn (EaEntry $entry): int => (int) $entry->day)->all());
        $this->assertSame(['Rohstoffe', 'Wareneinkäufe', 'Rohstoffe', 'Rohstoffe'], $entries->pluck('kind_type')->all());
        $this->assertSame([100, 100, 100, 50], $entries->map(static fn (EaEntry $entry): int => (int) $entry->business_share)->all());
    }

    public function test_existing_booking_with_a_whitespace_normalized_receipt_is_a_duplicate(): void
    {
        $token = $this->tokenFor();
        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => 5, 'day' => 5,
            'direction' => 'expense', 'kind_type' => 'Software', 'category' => 'Software', 'business_share' => 100,
            'amount_cents' => 350, 'business_amount_cents' => 350, 'receipt_no' => 'R 4',
        ]);

        $csv = implode("\n", [
            'Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            '05.05.2026;Ausgabe;Software;Abo;3,50;100;R  4',
        ]);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ]);

        $response->assertOk()
            ->assertJsonPath('created', 0)
            ->assertJsonPath('duplicates', 1);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
    }

    public function test_deduplication_does_not_cross_brands(): void
    {
        $token = $this->tokenFor();
        EaEntry::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026, 'month' => 5, 'day' => 5,
            'direction' => 'income', 'kind_type' => 'Dienstleistung', 'category' => 'Dienstleistung', 'business_share' => 100,
            'amount_cents' => 1000, 'business_amount_cents' => 1000, 'receipt_no' => 'R-5',
        ]);

        $csv = implode("\n", [
            'Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            '05.05.2026;Einnahme;Dienstleistung;Honorar;10,00;100;R-5',
        ]);

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ])->assertOk()
            ->assertJsonPath('created', 1)
            ->assertJsonPath('duplicates', 0);

        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(1, EaEntry::where('brand', self::OTHER_BRAND)->count());
    }

    /** D-110: die englische `category`-Spalte löst einen Legacy-Alias der Art auf. */
    public function test_import_resolves_a_legacy_kind_alias_from_the_english_category_column(): void
    {
        $token = $this->tokenFor();
        $csv = implode("\n", [
            'Date;Direction;Category;Description;Amount;Business Share;Receipt No',
            '05.05.2026;Ausgabe;Drucker 40% privat;Toner;19,90;100;R-LEGACY',
        ]);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ]);

        $response->assertOk()
            ->assertJsonPath('created', 1)
            ->assertJsonPath('skipped', 0)
            ->assertJsonPath('errors', []);

        $entry = EaEntry::forCurrentBrand()->firstOrFail();
        $this->assertSame('Drucker', $entry->kind_type);
        $this->assertSame('Drucker', $entry->category);
        $this->assertSame('R-LEGACY', $entry->receipt_no);
    }

    /**
     * D-119: im CSV-Import bleibt die Kategorie aus der Art abgeleitet; die
     * Pflicht der interaktiven Schreibpfade gilt hier nicht als Zeilenfehler.
     */
    public function test_import_derives_the_required_category_from_the_kind(): void
    {
        $token = $this->tokenFor();
        $csv = implode("\n", [
            'Datum;Richtung;Buchungsart;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            '05.05.2026;Ausgabe;Software;Abo;19,90;100;R-NOCAT',
        ]);

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ])
            ->assertOk()
            ->assertJsonPath('created', 1)
            ->assertJsonPath('skipped', 0);

        $entry = EaEntry::forCurrentBrand()->firstOrFail();
        $this->assertSame($entry->kind_type, $entry->category);
    }

    /** D-107: eine unbekannte Kategorie ist ein Zeilenfehler, kein 9230-Fallback. */
    public function test_import_skips_an_unknown_category_and_reports_its_line(): void
    {
        $token = $this->tokenFor();
        $csv = implode("\n", [
            'Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            '05.05.2026;Ausgabe;Software;Abo;19,90;100;R-1',
            '06.05.2026;Ausgabe;Unbekannte Art;Abo;10,00;100;R-2',
            '07.05.2026;Ausgabe;Wareneinkäufe;Waren;5,00;100;R-3',
        ]);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ]);

        $response->assertOk()
            ->assertJsonPath('created', 2)
            ->assertJsonPath('skipped', 1);

        $this->assertSame([3], array_column($response->json('errors'), 'line'));
        $this->assertStringContainsString('keine definierte Einnahmen- oder Ausgabenart', (string) $response->json('errors.0.message'));

        $entries = EaEntry::forCurrentBrand()->orderBy('id')->get();
        $this->assertSame(['Software', 'Wareneinkäufe'], $entries->pluck('category')->all());
        $this->assertSame(['9190', '9100'], $entries->pluck('e1a_code')->all());
        $this->assertSame(['R-1', 'R-3'], $entries->pluck('receipt_no')->all());
    }
}
