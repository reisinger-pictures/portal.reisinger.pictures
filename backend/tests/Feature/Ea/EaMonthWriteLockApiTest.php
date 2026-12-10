<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAssetDocument;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaHour;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Models\EaTravelTrip;
use App\Models\EaWarehouseEntry;
use App\Services\Ea\EaMonthCloseResult;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Storage;

/**
 * D-136/#321: steuerlich relevante EA-Schreibzugriffe sperren einen
 * abgeschlossenen Monat nicht mehr — sie machen ihn automatisch dirty.
 *
 * Der zentrale Guard (`EnsureEaMonthWritable`) löst weiterhin den Zielmonat
 * auf, markiert ihn aber nur nach einem erfolgreichen Request (>= 200, < 300)
 * über `EaMonthDirtyService`. Der Abschluss wird aufgehoben, ein
 * `month_dirtied`-Audit hält Ursache und betroffene Monate fest, und der
 * nächste Nachweis ist eine signierte Berichtigung.
 */
class EaMonthWriteLockApiTest extends EaBookkeepingTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
        config(['file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32))]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();
    }

    private function closeMonth(string $token, int $year, int $month): void
    {
        // D-124: der echte Abschluss tritt nach dem Upload der signierten
        // Monatsfassung ein.
        $this->signedMonthlyPdf($year, $month);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/close', ['year' => $year, 'month' => $month])
            ->assertOk()
            ->assertJsonPath('report.status', 'closed');
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function entryPayload(array $overrides = []): array
    {
        return array_merge([
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'direction' => 'expense',
            'kind_type' => 'Software', 'category' => 'Software',
            'description' => 'Wartung',
            'business_share' => 100,
            'amount_cents' => 1000,
            'receipt_no' => 'LOCK-1',
        ], $overrides);
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function assetPayload(array $overrides = []): array
    {
        return array_merge([
            'name' => 'Geschütztes Gut',
            'invoice_no' => 'LOCK-ASSET-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-05-04',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 70,
            'method' => 'linear',
        ], $overrides);
    }

    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    private function uploadDocument(string $token, int $year, int $month, string $receiptNo): int
    {
        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', '%PDF-1.4 '.$receiptNo),
            'year' => $year,
            'month' => $month,
            'receipt_no' => $receiptNo,
        ]);

        $response->assertCreated();

        return (int) $response->json('document.id');
    }

    /** @return Collection<int, EaAuditLog> */
    private function dirtiedLogs(int $year, int $month): Collection
    {
        return EaAuditLog::forCurrentBrand()
            ->where('action', 'month_dirtied')
            ->get()
            ->filter(static function (EaAuditLog $log) use ($year, $month): bool {
                $payload = is_array($log->payload) ? $log->payload : [];

                return (int) ($payload['year'] ?? 0) === $year && (int) ($payload['month'] ?? 0) === $month;
            })
            ->values();
    }

    private function assertDirtied(int $year, int $month): EaAuditLog
    {
        $this->assertDatabaseHas('ea_monthly_reports', [
            'brand' => BrandRegistry::currentId(),
            'year' => $year,
            'month' => $month,
            'status' => 'open',
            'closed_at' => null,
        ]);

        $logs = $this->dirtiedLogs($year, $month);
        $this->assertCount(1, $logs);

        $payload = $logs->first()->payload;
        $this->assertSame($year, (int) $payload['year']);
        $this->assertSame($month, (int) $payload['month']);
        $this->assertIsString($payload['cause']);
        $this->assertNotSame('', $payload['cause']);
        $this->assertIsArray($payload['affected_months']);
        $this->assertContains(['year' => $year, 'month' => $month], $payload['affected_months']);

        return $logs->first();
    }

    private function assertMonthView(string $token, int $year, int $month, bool $dirty, ?string $required): void
    {
        $this->withHeaders($this->bearer($token))
            ->getJson("/api/management/ea/month?year={$year}&month={$month}")
            ->assertOk()
            ->assertJsonPath('report.dirty', $dirty)
            ->assertJsonPath('signature.required', $required);
    }

    private function monthReport(int $year, int $month): EaMonthlyReport
    {
        return EaMonthlyReport::forCurrentBrand()->where('year', $year)->where('month', $month)->firstOrFail();
    }

    public function test_writing_entries_into_a_closed_month_marks_it_dirty_once(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $created = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload())
            ->assertCreated()
            ->json('entry.id');

        // #129: der Abschluss verlangt zu jeder Buchung einen Beleg.
        $this->uploadDocument($token, 2026, 5, 'LOCK-1');
        $this->closeMonth($token, 2026, 5);

        $second = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload(['receipt_no' => 'LOCK-2']))
            ->assertCreated()
            ->json('entry.id');

        $audit = $this->assertDirtied(2026, 5);
        $this->assertSame('ea_monthly_report', $audit->subject_type);
        $this->assertSame('ea_entry', $audit->payload['subject_type']);
        $this->assertSame($second, (int) $audit->payload['subject_id']);
        $this->assertStringContainsString('entries.store', (string) $audit->payload['cause']);

        // Weitere Schreibvorgänge im selben dirty-Zeitraum erzeugen keinen
        // zweiten Audit-Eintrag.
        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$created, $this->entryPayload(['amount_cents' => 2000]))
            ->assertOk();
        $this->withHeaders($this->bearer($token))
            ->deleteJson('/api/management/ea/entries/'.$second)
            ->assertOk();

        $this->assertCount(1, $this->dirtiedLogs(2026, 5));
        $this->assertMonthView($token, 2026, 5, true, 'correction');
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(2000, (int) EaEntry::forCurrentBrand()->firstOrFail()->amount_cents);
        $this->assertSame($brand, BrandRegistry::currentId());
    }

    public function test_moving_an_entry_between_closed_months_dirties_both_and_persists_the_new_month(): void
    {
        $token = $this->tokenFor();

        $mayId = (int) $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload(['receipt_no' => 'MOVE-MAY']))
            ->assertCreated()
            ->json('entry.id');
        $julyId = (int) $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload([
                'month' => 7,
                'receipt_no' => 'MOVE-JULY',
            ]))
            ->assertCreated()
            ->json('entry.id');

        $this->uploadDocument($token, 2026, 5, 'MOVE-MAY');
        $this->uploadDocument($token, 2026, 7, 'MOVE-JULY');
        $this->closeMonth($token, 2026, 5);
        $this->closeMonth($token, 2026, 7);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$mayId, $this->entryPayload([
                'month' => 7,
                'day' => 6,
                'receipt_no' => 'MOVE-NEW',
                'amount_cents' => 2750,
            ]))
            ->assertOk()
            ->assertJsonPath('entry.year', 2026)
            ->assertJsonPath('entry.month', 7)
            ->assertJsonPath('entry.amount_cents', 2750)
            ->assertJsonPath('entry.business_amount_cents', 2750);

        $mayDirty = $this->assertDirtied(2026, 5);
        $julyDirty = $this->assertDirtied(2026, 7);
        $this->assertContains(['year' => 2026, 'month' => 5], $mayDirty->payload['affected_months']);
        $this->assertContains(['year' => 2026, 'month' => 7], $mayDirty->payload['affected_months']);
        $this->assertContains(['year' => 2026, 'month' => 5], $julyDirty->payload['affected_months']);
        $this->assertContains(['year' => 2026, 'month' => 7], $julyDirty->payload['affected_months']);
        $this->assertDatabaseHas('ea_entries', [
            'id' => $mayId,
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 7,
            'day' => 6,
            'receipt_no' => 'MOVE-NEW',
            'amount_cents' => 2750,
            'business_amount_cents' => 2750,
        ]);
        $this->assertDatabaseHas('ea_entries', [
            'id' => $julyId,
            'month' => 7,
            'receipt_no' => 'MOVE-JULY',
            'amount_cents' => 1000,
        ]);
        $this->assertDatabaseCount('ea_entries', 2);
        $this->assertMonthView($token, 2026, 5, true, 'correction');
        $this->assertMonthView($token, 2026, 7, true, 'correction');
    }

    public function test_document_hours_warehouse_and_travel_writes_mark_the_month_dirty(): void
    {
        $token = $this->tokenFor();

        $documentId = $this->uploadDocument($token, 2026, 5, 'LOCK-DOC-1');
        $tripId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', [
                'year' => 2026, 'month' => 5, 'receipt_no' => 'LOCK-TRIP-1',
                'vehicle' => 'Privatauto', 'kilometres' => 120, 'passengers' => 1,
                'country' => 'Österreich', 'purpose' => 'Geschäftlich',
                'days' => 2, 'meals' => 1,
                'with_receipts' => true, 'business_share' => 80,
            ])
            ->assertCreated()
            ->json('trip.id');
        $this->uploadDocument($token, 2026, 5, 'LOCK-TRIP-1');

        $this->closeMonth($token, 2026, 5);

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', '%PDF-1.4 LOCK-DOC-2'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'LOCK-DOC-2',
        ])->assertCreated();
        $this->withHeaders($this->bearer($token))->deleteJson('/api/management/ea/documents/'.$documentId)->assertOk();
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', ['date' => '2026-05-05', 'time' => '09:00', 'minutes' => 90])
            ->assertCreated();
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', [
                'year' => 2026, 'month' => 5, 'day' => 5,
                'description' => 'Druckerpapier', 'supplier' => 'Bürobedarf GmbH',
                'amount_cents' => 1250, 'receipt_no' => 'LOCK-WE-1',
                'expense_kind' => 'Wareneinkäufe',
            ])
            ->assertCreated();
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', [
                'year' => 2026, 'month' => 5, 'receipt_no' => 'LOCK-TRIP-2',
                'vehicle' => 'Privatauto', 'kilometres' => 60, 'passengers' => 1,
                'country' => 'Österreich', 'purpose' => 'Geschäftlich',
                'days' => 1, 'meals' => 0,
                'with_receipts' => true, 'business_share' => 80,
            ])
            ->assertCreated();
        $this->uploadDocument($token, 2026, 5, 'LOCK-TRIP-2');
        $this->withHeaders($this->bearer($token))->deleteJson('/api/management/ea/travel/'.$tripId)->assertOk();

        $this->assertDirtied(2026, 5);
        $this->assertSame(1, EaHour::forCurrentBrand()->count());
        $this->assertSame(1, EaWarehouseEntry::forCurrentBrand()->count());
        $this->assertSame(1, EaTravelTrip::forCurrentBrand()->count());
        $this->assertSame(5, EaTravelTrip::forCurrentBrand()->firstOrFail()->month);
    }

    public function test_asset_and_group_writes_mark_their_months_dirty(): void
    {
        $this->travelTo('2026-05-10 09:00:00');
        $token = $this->tokenFor();

        $assetId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload())
            ->assertCreated()
            ->json('asset.id');
        $groupId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/asset-groups', ['name' => 'Geschützte Gruppe', 'business_share' => 60])
            ->assertCreated()
            ->json('group.id');

        // #384: die Entnahme trägt ihre Nummer erst aus der Vorbereitung;
        // der Beleg zum Abschluss muss dieselbe (vergebene) Nummer tragen.
        // Das mitgelieferte `LOCK-ASSET-1` wird beim Anlegen verworfen.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026, 'month' => 5])
            ->assertOk()
            ->assertJsonPath('prepared.ang', 1);
        $receiptNo = EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->value('receipt_no');
        $this->assertIsString($receiptNo);
        $this->uploadDocument($token, 2026, 5, $receiptNo);
        $this->closeMonth($token, 2026, 5);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/assets/'.$assetId, $this->assetPayload(['name' => 'Umbenannt']))
            ->assertOk();
        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/asset-groups/'.$groupId, ['name' => 'Anders', 'business_share' => 60])
            ->assertOk();
        $this->withHeaders($this->bearer($token))
            ->deleteJson('/api/management/ea/asset-groups/'.$groupId)
            ->assertOk();
        $this->withHeaders($this->bearer($token))
            ->deleteJson('/api/management/ea/assets/'.$assetId)
            ->assertOk();

        // Auch neue Anlagen in den zuvor geschlossenen Monat sind erlaubt und
        // markieren ihn dirty (Kaufmonat bzw. Anlagemonat der Gruppe).
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload([
                'name' => 'Zweites Gut', 'invoice_no' => 'LOCK-ASSET-2',
            ]))
            ->assertCreated();
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/asset-groups', ['name' => 'Neue Gruppe', 'business_share' => 60])
            ->assertCreated();

        $audit = $this->assertDirtied(2026, 5);
        $this->assertSame('ea_asset', $audit->payload['subject_type']);
        $this->assertDatabaseHas('ea_asset_groups', ['name' => 'Neue Gruppe']);
    }

    public function test_disposal_in_a_closed_month_marks_the_stichtag_month_dirty(): void
    {
        $token = $this->tokenFor();

        // 100 % Betriebsanteil: das Anlegen bucht keine Entnahme.
        $assetId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload([
                'purchase_date' => '2026-03-04',
                'invoice_no' => 'LOCK-DISPOSE-1',
                'business_share' => 100,
            ]))
            ->assertCreated()
            ->json('asset.id');

        $this->uploadDocument($token, 2026, 5, 'LOCK-DISPOSE-1');
        $this->closeMonth($token, 2026, 5);
        // Ein zweiter abgeschlossener Monat macht sichtbar, ob ein Replay mit
        // fremdem Stichtag einen falschen Monat verunreinigt.
        $this->uploadDocument($token, 2026, 8, 'LOCK-DISPOSE-2');
        $this->closeMonth($token, 2026, 8);

        // Erlös und Restbuchwert entstehen am Stichtag; der Monat ist
        // abgeschlossen und muss trotzdem als Nachweis verunreinigt werden.
        $payload = ['disposed_on' => '2026-05-15', 'disposal_proceeds_cents' => 50000];
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/'.$assetId.'/dispose', $payload)
            ->assertCreated();

        $audit = $this->assertDirtied(2026, 5);
        $this->assertSame('ea_asset', $audit->payload['subject_type']);

        // Ein Replay mit einem anderen Stichtag schreibt nichts; ohne die
        // Stammprüfung im Guard würde der zweite Monat fälschlich dirty.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/'.$assetId.'/dispose', [
                'disposed_on' => '2026-08-15', 'disposal_proceeds_cents' => 50000,
            ])
            ->assertOk();
        $this->assertCount(0, $this->dirtiedLogs(2026, 8));
        $this->assertCount(1, $this->dirtiedLogs(2026, 5));
    }

    public function test_a_german_disposal_date_still_marks_the_stichtag_month_dirty(): void
    {
        $token = $this->tokenFor();

        $assetId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload([
                'purchase_date' => '2026-02-04',
                'invoice_no' => 'LOCK-DISPOSE-DE',
                'business_share' => 100,
            ]))
            ->assertCreated()
            ->json('asset.id');

        $this->uploadDocument($token, 2026, 7, 'LOCK-DISPOSE-DE');
        $this->closeMonth($token, 2026, 7);

        // Der Request validiert `disposed_on` als `date` und akzeptiert deshalb
        // auch die deutsche Schreibweise; der Monats-Guard muss sie genauso
        // auflösen wie ISO, sonst bucht die Ausscheidung ohne Nachweis-Audit.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/'.$assetId.'/dispose', [
                'disposed_on' => '15.07.2026',
                'disposal_proceeds_cents' => 10000,
            ])
            ->assertCreated();

        $audit = $this->assertDirtied(2026, 7);
        $this->assertSame('ea_asset', $audit->payload['subject_type']);
    }

    /** #396: für Betriebsgüter gibt es keine manuelle AfA-Buchung mehr — auch
     *  nicht (und gerade nicht) mit Wirkung in einen geschlossenen Dezember.
     *  Die 422 schreibt nichts und markiert den Monat nicht als dirty. */
    public function test_a_manual_business_afa_booking_is_rejected_and_does_not_dirty_a_closed_december(): void
    {
        $token = $this->tokenFor();
        $year = (int) now()->format('Y');

        // 100 % Betriebsanteil: das Anlegen bucht keine Entnahme.
        $assetId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload([
                'purchase_date' => $year.'-05-04',
                'business_share' => 100,
            ]))
            ->assertCreated()
            ->json('asset.id');

        $this->closeMonth($token, $year, 12);

        $rejected = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/'.$assetId.'/book-depreciation', ['year' => $year]);
        $rejected->assertUnprocessable();
        $this->assertStringContainsString('Abschlussvorbereitung', (string) $rejected->json('error'));

        $this->assertSame(0, EaEntry::forCurrentBrand()->where('month', 12)->count());
        $this->assertSame('closed', (string) $this->monthReport($year, 12)->status);
        $this->assertSame(
            0,
            EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->count(),
        );
    }

    public function test_document_positions_in_a_closed_month_are_allowed_and_dirty_the_month(): void
    {
        $token = $this->tokenFor();
        $document = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'LOCK-SPLIT',
            'original_name' => 'LOCK-SPLIT.pdf',
            'storage_path' => 'ea/'.BrandRegistry::currentId().'/LOCK-SPLIT.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'LOCK-SPLIT'),
            'total_cents' => 100000,
            'status' => 'uploaded',
        ]);

        $this->closeMonth($token, 2026, 5);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/'.$document->id.'/positions', [
                'total_cents' => 100000,
                'positions' => [[
                    'name' => 'Gut',
                    'label' => 'Gut Position',
                    'amount_cents' => 100000,
                    'business_share' => 100,
                    'useful_life_years' => 3,
                    'method' => 'linear',
                ]],
            ])
            ->assertCreated();

        $this->assertDirtied(2026, 5);
        $this->assertSame(1, EaAssetDocument::forCurrentBrand()->count());
    }

    public function test_group_assignment_and_attachment_mark_the_member_month_dirty(): void
    {
        $this->travelTo('2026-04-10 09:00:00');
        $token = $this->tokenFor();

        $groupId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/asset-groups', ['name' => 'Offene Gruppe', 'business_share' => 60])
            ->assertCreated()
            ->json('group.id');
        $assetId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload([
                'purchase_date' => '2026-05-04', 'business_share' => 100,
            ]))
            ->assertCreated()
            ->json('asset.id');
        $this->uploadDocument($token, 2026, 5, 'LOCK-ASSET-1');

        $this->closeMonth($token, 2026, 5);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/asset-groups/'.$groupId.'/assets', ['asset_id' => $assetId])
            ->assertOk();
        $this->withHeaders($this->bearer($token))
            ->deleteJson('/api/management/ea/asset-groups/'.$groupId.'/assets/'.$assetId)
            ->assertOk();

        $documentId = $this->uploadDocument($token, 2026, 6, 'LOCK-ATTACH-1');
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/'.$assetId.'/documents', ['document_id' => $documentId])
            ->assertCreated();
        $this->withHeaders($this->bearer($token))
            ->deleteJson('/api/management/ea/assets/'.$assetId.'/documents/'.$documentId)
            ->assertOk();

        $this->assertDirtied(2026, 5);
        $this->assertSame(0, EaAssetDocument::forCurrentBrand()->count());
    }

    public function test_prepared_invoice_payment_in_a_closed_month_marks_it_dirty_and_replay_does_not(): void
    {
        $this->travelTo('2026-05-10 09:00:00');
        $token = $this->tokenFor();

        $preparationId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/invoice-preparations', [
                'invoice_number' => 'P-2026-0094-0001',
                'year' => 2026, 'month' => 5, 'day' => 4, 'amount_cents' => 5000,
            ])
            ->assertCreated()
            ->json('preparation.id');

        $this->closeMonth($token, 2026, 5);

        // #404: Zahlungsdatum am eingefrorenen „heute“ (nicht danach).
        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/invoice-preparations/'.$preparationId.'/mark-paid', ['paid_date' => '2026-05-10'])
            ->assertOk();

        $this->assertDirtied(2026, 5);
        $this->assertDatabaseCount('ea_entries', 1);

        // Eine zweite Zahlung im offenen Juni bleibt möglich. #404: erst nach
        // einem „heute“ im Juni sind die Juni-Daten buchbar (Token neu).
        $this->travelTo('2026-06-10 09:00:00');
        $token = $this->tokenFor();
        $junePreparationId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/invoice-preparations', [
                'invoice_number' => 'P-2026-0094-0002',
                'year' => 2026, 'month' => 6, 'day' => 4, 'amount_cents' => 5000,
            ])
            ->assertCreated()
            ->json('preparation.id');
        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/invoice-preparations/'.$junePreparationId.'/mark-paid', ['paid_date' => '2026-06-03'])
            ->assertOk();
        $this->assertDatabaseCount('ea_entries', 2);

        // #384: die bezahlte Juni-Buchung erhält ihre `R-…`-Nummer erst in
        // der Vorbereitung; der Beleg zum Abschluss trägt diese Nummer.
        // Das mitgelieferte `P-2026-0094-0002` wird beim Anlegen verworfen.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026, 'month' => 6])
            ->assertOk();
        $receiptNo = EaEntry::query()
            ->where('external_id', 'invoice-preparation:'.$junePreparationId)
            ->value('receipt_no');
        $this->assertIsString($receiptNo);
        $this->uploadDocument($token, 2026, 6, $receiptNo);
        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => 6, 'day' => 30,
            'direction' => 'expense', 'kind_type' => 'SV-Beiträge', 'category' => 'SV-Beiträge',
            'e1a_code' => '9225', 'business_share' => 100,
            'amount_cents' => 3885, 'business_amount_cents' => 3885,
            'description' => 'Q2-SV-Zahlung', 'receipt_no' => 'SV-Q2-2026',
        ]);
        $this->uploadDocument($token, 2026, 6, 'SV-Q2-2026');

        $this->closeMonth($token, 2026, 6);

        // Ein bereits bezahlter Vormerkposten ist ein Replay ohne neue
        // Buchung: kein zweiter `month_dirtied` im Juni.
        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/invoice-preparations/'.$junePreparationId.'/mark-paid', ['paid_date' => '2026-06-03'])
            ->assertOk();
        $this->assertCount(0, $this->dirtiedLogs(2026, 6));
        // Zwei Zahlungsbuchungen plus die Q2-SV-Buchung.
        $this->assertDatabaseCount('ea_entries', 3);
    }

    public function test_signature_capture_stays_available_in_a_closed_month(): void
    {
        $token = $this->tokenFor();

        $this->closeMonth($token, 2026, 7);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', [
                'year' => 2026, 'month' => 7, 'provider' => 'TestSign', 'status' => 'signed',
            ])
            ->assertOk()
            ->assertJsonPath('signature.status', 'signed');

        $this->assertSame(1, EaSignature::forCurrentBrand()->count());
        $this->assertCount(0, $this->dirtiedLogs(2026, 7));
        $this->assertSame('closed', $this->monthReport(2026, 7)->status);
    }

    public function test_signed_only_months_are_writable_and_do_not_get_dirtied(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $assetId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload([
                'purchase_date' => '2026-04-04', 'invoice_no' => 'LOCK-APR-1',
            ]))
            ->assertCreated()
            ->json('asset.id');

        foreach ([5, 4] as $month) {
            EaSignature::create([
                'brand' => $brand, 'year' => 2026, 'month' => $month,
                'provider' => 'TestSign', 'status' => 'signed',
            ]);
        }

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload())
            ->assertCreated();
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', ['date' => '2026-05-05', 'time' => '09:00', 'minutes' => 90])
            ->assertCreated();
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', [
                'year' => 2026, 'month' => 5, 'day' => 5,
                'description' => 'Druckerpapier', 'supplier' => 'Bürobedarf GmbH',
                'amount_cents' => 1250, 'receipt_no' => 'LOCK-WE-S',
                'expense_kind' => 'Wareneinkäufe',
            ])
            ->assertCreated();
        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', '%PDF-1.4 LOCK-DOC-S'),
            'year' => 2026, 'month' => 5, 'receipt_no' => 'LOCK-DOC-S',
        ])->assertCreated();
        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/assets/'.$assetId, $this->assetPayload([
                'purchase_date' => '2026-04-04', 'invoice_no' => 'LOCK-APR-1',
            ]))
            ->assertOk();

        // Ohne signierte Monats-PDF gibt es keinen Nachweis, den eine
        // Änderung verunreinigen könnte.
        $this->assertCount(0, $this->dirtiedLogs(2026, 5));
        $this->assertCount(0, $this->dirtiedLogs(2026, 4));
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('month', 5)->count());
        $this->assertSame(1, EaHour::forCurrentBrand()->count());
    }

    public function test_failed_validation_does_not_dirty_the_month(): void
    {
        $token = $this->tokenFor();
        $this->uploadDocument($token, 2026, 5, 'LOCK-1');
        $this->closeMonth($token, 2026, 5);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload(['description' => '']))
            ->assertUnprocessable();

        $this->assertCount(0, $this->dirtiedLogs(2026, 5));
        $this->assertSame('closed', $this->monthReport(2026, 5)->status);
        $this->assertMonthView($token, 2026, 5, false, null);
    }

    public function test_another_brands_closed_month_does_not_dirty_this_brand(): void
    {
        $token = $this->tokenFor();

        EaMonthlyReport::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5,
            'status' => 'closed', 'closed_at' => now(),
        ]);
        EaDocument::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5,
            'original_name' => 'Berichtigung-monthly-2026-05.pdf',
            'storage_path' => 'ea/srp/foreign.pdf', 'mime_type' => 'application/pdf',
            'size_bytes' => 10, 'sha256' => hash('sha256', 'foreign'), 'status' => 'signed',
            'signed_storage_path' => 'ea/srp/foreign-signed.pdf', 'signed_at' => now(),
        ]);
        EaSignature::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5,
            'provider' => 'FremdSign', 'status' => 'signed',
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload())
            ->assertCreated();
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', ['date' => '2026-05-05', 'time' => '09:00', 'minutes' => 60])
            ->assertCreated();

        $this->assertSame(0, EaAuditLog::where('action', 'month_dirtied')->count());
        $this->assertSame(0, EaMonthlyReport::forCurrentBrand()->count());
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(1, EaHour::forCurrentBrand()->count());
    }

    public function test_the_reopen_endpoint_is_gone(): void
    {
        $token = $this->tokenFor();
        $this->closeMonth($token, 2026, 5);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/reopen', ['year' => 2026, 'month' => 5])
            ->assertNotFound();

        $this->assertSame(0, EaAuditLog::where('action', 'month_reopened')->count());
        $this->assertSame('closed', $this->monthReport(2026, 5)->status);
    }

    public function test_month_view_exposes_dirty_and_required_signature(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk()
            ->assertJsonPath('report.dirty', false)
            ->assertJsonPath('signature.required', 'initial')
            ->assertJsonPath('signature.signed_pdf', false);

        $this->closeMonth($token, 2026, 5);
        $this->assertMonthView($token, 2026, 5, false, null);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload())
            ->assertCreated();
        $this->assertMonthView($token, 2026, 5, true, 'correction');
    }

    public function test_a_stale_signed_monthly_proof_blocks_manual_close(): void
    {
        $token = $this->tokenFor();
        $this->uploadDocument($token, 2026, 5, 'LOCK-1');
        $this->closeMonth($token, 2026, 5);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload(['receipt_no' => 'LOCK-2']))
            ->assertCreated();
        $this->assertDirtied(2026, 5);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/close', ['year' => 2026, 'month' => 5])
            ->assertUnprocessable()
            ->assertJsonPath('blocked', EaMonthCloseResult::BLOCK_STALE_PROOF)
            ->assertJsonPath('year', 2026)
            ->assertJsonPath('month', 5);

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/close', ['year' => 2026, 'month' => 5]);
        $this->assertStringContainsString('Berichtigung', (string) $response->json('message'));

        $this->assertSame('open', $this->monthReport(2026, 5)->status);
        $this->assertSame(1, EaAuditLog::where('action', 'month_closed')->count());
        $this->assertMonthView($token, 2026, 5, true, 'correction');
    }

    public function test_a_signed_correction_closes_a_dirty_month_and_resets_the_proof(): void
    {
        $token = $this->tokenFor();
        $this->uploadDocument($token, 2026, 5, 'LOCK-1');
        $this->closeMonth($token, 2026, 5);

        // Eine Änderung nach der Signatur macht den Monat dirty und liefert
        // die Grundlage für die Berichtigung.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload(['receipt_no' => 'LOCK-2']))
            ->assertCreated();
        $this->uploadDocument($token, 2026, 5, 'LOCK-2');
        $this->assertDirtied(2026, 5);

        $unsigned = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/corrections', [
                'kind' => 'berichtigung', 'year' => 2026, 'month' => 5,
            ])
            ->assertCreated()
            ->json('document');
        $this->assertSame('Berichtigung-2026-05.pdf', $unsigned['original_name']);

        $signed = $this->postJson('/api/test/ea/sign-document/'.$unsigned['id'])->assertOk()->getContent();
        $this->assertIsString($signed);

        $this->withHeaders($this->uploadHeaders($token))
            ->post('/api/management/ea/documents/'.$unsigned['id'].'/signed', [
                'file' => UploadedFile::fake()->createWithContent('signiert.pdf', $signed),
            ])
            ->assertOk()
            ->assertJsonPath('document.status', 'signed')
            ->assertJsonPath('closed', true)
            ->assertJsonPath('report.status', 'closed');

        $this->assertSame('closed', $this->monthReport(2026, 5)->status);
        $this->assertNotNull($this->monthReport(2026, 5)->closed_at);
        $this->assertSame(2, EaAuditLog::where('action', 'month_closed')->count());
        $closed = EaAuditLog::where('action', 'month_closed')->orderByDesc('id')->firstOrFail();
        $this->assertSame('berichtigung', $closed->payload['proof_kind']);
        // Der Signatur-Upload selbst ist kein dirty machender Schreibzugriff.
        $this->assertCount(1, $this->dirtiedLogs(2026, 5));
        $this->assertMonthView($token, 2026, 5, false, null);

        // Der neue Nachweis setzt die Grenze: eine weitere Änderung macht den
        // Monat erneut dirty und verlangt eine neue Berichtigung.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload(['receipt_no' => 'LOCK-3']))
            ->assertCreated();
        $this->assertSame('open', $this->monthReport(2026, 5)->status);
        $this->assertCount(2, $this->dirtiedLogs(2026, 5));
        $this->assertMonthView($token, 2026, 5, true, 'correction');
    }

    /**
     * D-136: eine vor dem Upload erzeugte Berichtigung listet nicht die
     * Änderungen danach. Der signierte Upload wird mit `stale_content`
     * abgelehnt; eine neu erzeugte Berichtigung schließt den Monat.
     */
    public function test_a_correction_with_changes_after_its_creation_is_rejected_as_stale(): void
    {
        $token = $this->tokenFor();
        $this->uploadDocument($token, 2026, 5, 'LOCK-1');
        $this->closeMonth($token, 2026, 5);

        // Änderung A macht den Monat dirty und erscheint in der Berichtigung.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload(['receipt_no' => 'LOCK-A']))
            ->assertCreated();
        $this->uploadDocument($token, 2026, 5, 'LOCK-A');
        $this->assertDirtied(2026, 5);

        $stale = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/corrections', ['kind' => 'berichtigung', 'year' => 2026, 'month' => 5])
            ->assertCreated()
            ->json('document');

        // Änderung B nach der Erzeugung der Berichtigung.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload(['receipt_no' => 'LOCK-B']))
            ->assertCreated();
        $this->uploadDocument($token, 2026, 5, 'LOCK-B');

        $signedStale = $this->postJson('/api/test/ea/sign-document/'.$stale['id'])->assertOk()->getContent();
        $this->withHeaders($this->uploadHeaders($token))
            ->post('/api/management/ea/documents/'.$stale['id'].'/signed', [
                'file' => UploadedFile::fake()->createWithContent('signiert.pdf', $signedStale),
            ])
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'stale_content');

        $this->assertSame('open', $this->monthReport(2026, 5)->status);
        $this->assertNull($this->monthReport(2026, 5)->closed_at);
        $this->assertCount(1, $this->dirtiedLogs(2026, 5));
        $this->assertMonthView($token, 2026, 5, true, 'correction');

        // Die neue Berichtigung enthält A und B und schließt den Monat.
        $fresh = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/corrections', ['kind' => 'berichtigung', 'year' => 2026, 'month' => 5])
            ->assertCreated()
            ->json('document');
        $this->assertNotSame($stale['id'], $fresh['id']);
        $signedFresh = $this->postJson('/api/test/ea/sign-document/'.$fresh['id'])->assertOk()->getContent();

        $this->withHeaders($this->uploadHeaders($token))
            ->post('/api/management/ea/documents/'.$fresh['id'].'/signed', [
                'file' => UploadedFile::fake()->createWithContent('signiert.pdf', $signedFresh),
            ])
            ->assertOk()
            ->assertJsonPath('closed', true)
            ->assertJsonPath('report.status', 'closed');
        $this->assertMonthView($token, 2026, 5, false, null);
    }

    /**
     * D-136: der alte Nachweis bleibt herunterladbar, schließt einen dirty
     * gewordenen Monat aber nicht erneut. Verlangt ist die signierte
     * Berichtigung; erst danach ist der Monat wieder sauber geschlossen.
     */
    public function test_reupload_of_a_signed_monthly_pdf_is_refused_for_a_dirty_month(): void
    {
        $token = $this->tokenFor();
        $this->uploadDocument($token, 2026, 5, 'LOCK-1');
        $this->closeMonth($token, 2026, 5);
        $oldProofId = (int) $this->signedMonthlyPdf(2026, 5)->id;

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload(['receipt_no' => 'LOCK-2']))
            ->assertCreated();
        $this->uploadDocument($token, 2026, 5, 'LOCK-2');
        $this->assertDirtied(2026, 5);

        $pdf = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/pdf/month?year=2026&month=5')
            ->assertOk()
            ->getContent();
        $this->assertIsString($pdf);

        $rejected = $this->withHeaders($this->uploadHeaders($token))
            ->post('/api/management/ea/documents/monthly-signed', [
                'year' => '2026', 'month' => '5',
                'file' => UploadedFile::fake()->createWithContent('Monatsbericht.pdf', $this->signedBytes($pdf)),
            ])
            ->assertStatus(409)
            ->assertJsonPath('reason', 'correction_required');
        $this->assertStringContainsString('Berichtigung signieren', (string) $rejected->json('error'));

        // Nichts geschrieben: der Monat bleibt dirty und verlangt weiterhin
        // eine Berichtigung.
        $this->assertSame('open', $this->monthReport(2026, 5)->status);
        $this->assertNull($this->monthReport(2026, 5)->closed_at);
        $this->assertCount(1, $this->dirtiedLogs(2026, 5));
        $this->assertMonthView($token, 2026, 5, true, 'correction');

        // Der alte Nachweis bleibt gespeichert und herunterladbar. Der
        // Testnachweis aus `signedMonthlyPdf()` hat noch keine echte Datei;
        // er bekommt hier dieselbe verschlüsselte Ablage wie ein Upload.
        $oldProof = EaDocument::findOrFail($oldProofId);
        $this->assertNotNull($oldProof->signed_storage_path);
        app(BoundFileEncryption::class)->store(
            (string) $oldProof->signed_storage_path,
            '%PDF-1.4 alter Monatsnachweis',
            BrandRegistry::currentId(),
            (string) $oldProof->id,
        );
        $download = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/documents/'.$oldProofId.'/signed/download')
            ->assertOk();
        $this->assertSame('%PDF-1.4 alter Monatsnachweis', $download->streamedContent());

        // Der saubere Weg: signierte Berichtigung schließt den Monat.
        $unsigned = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/corrections', ['kind' => 'berichtigung', 'year' => 2026, 'month' => 5])
            ->assertCreated()
            ->json('document');
        $signed = $this->postJson('/api/test/ea/sign-document/'.$unsigned['id'])->assertOk()->getContent();
        $this->withHeaders($this->uploadHeaders($token))
            ->post('/api/management/ea/documents/'.$unsigned['id'].'/signed', [
                'file' => UploadedFile::fake()->createWithContent('signiert.pdf', $signed),
            ])
            ->assertOk()
            ->assertJsonPath('closed', true)
            ->assertJsonPath('report.status', 'closed');
        $this->assertMonthView($token, 2026, 5, false, null);

        // Ein sauber geschlossener Monat lehnt einen weiteren Upload mit 409 ab.
        $this->withHeaders($this->uploadHeaders($token))
            ->post('/api/management/ea/documents/monthly-signed', [
                'year' => '2026', 'month' => '5',
                'file' => UploadedFile::fake()->createWithContent('Monatsbericht.pdf', $this->signedBytes($pdf)),
            ])
            ->assertStatus(409)
            ->assertJsonPath('reason', 'already_signed');
    }
}
