<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetDocument;
use App\Models\EaAssetGroup;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaHour;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Models\EaTravelTrip;
use App\Models\EaWarehouseEntry;
use App\Support\BrandRegistry;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;

/**
 * D-97/#94: „Monat abschließen“ ist ein echter, serverseitiger Schreibschutz.
 *
 * Der zentrale Guard (`EnsureEaMonthWritable`) löst für jeden mutierenden
 * Request unter `/api/management/ea/*` den Zielmonat auf und antwortet mit 422,
 * sobald der Monat abgeschlossen oder signiert ist. Signatur-Erfassung und
 * Wiederöffnen bleiben die Nachweis- bzw. Ausnahmepfade.
 */
class EaMonthWriteLockApiTest extends EaBookkeepingTestCase
{
    private const LOCKED = 'Der Monat %02d/%d ist abgeschlossen oder signiert; Buchungen, Belege, Stunden, Wareneingänge und Anlagen dieses Monats sind gesperrt.';

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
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
            'name' => 'Gesperrtes Gut',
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

    private function assertLocked(TestResponse $response, int $year, int $month, string $reason): void
    {
        $response->assertUnprocessable()
            ->assertJsonPath('error', sprintf(self::LOCKED, $month, $year))
            ->assertJsonPath('locked', $reason)
            ->assertJsonPath('year', $year)
            ->assertJsonPath('month', $month);
    }

    public function test_closing_a_month_blocks_creating_changing_and_deleting_entries(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $created = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload())
            ->assertCreated()
            ->json('entry.id');

        // #129: der Abschluss verlangt zu jeder Buchung einen Beleg; die
        // Sperre selbst bleibt das Ziel dieses Tests.
        $this->uploadDocument($token, 2026, 5, 'LOCK-1');

        $this->closeMonth($token, 2026, 5);

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/entries', $this->entryPayload(['receipt_no' => 'LOCK-2'])),
            2026,
            5,
            'closed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->putJson('/api/management/ea/entries/'.$created, $this->entryPayload(['amount_cents' => 2000])),
            2026,
            5,
            'closed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->deleteJson('/api/management/ea/entries/'.$created),
            2026,
            5,
            'closed',
        );

        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(1000, (int) EaEntry::forCurrentBrand()->firstOrFail()->amount_cents);
    }

    public function test_closing_a_month_blocks_documents_hours_warehouse_and_travel(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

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

        // #132: die Reise zählt in der Belegpflicht des Monats.
        $this->uploadDocument($token, 2026, 5, 'LOCK-TRIP-1');

        $this->closeMonth($token, 2026, 5);

        $this->assertLocked(
            $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
                'file' => UploadedFile::fake()->createWithContent('beleg.pdf', '%PDF-1.4 LOCK-DOC-2'),
                'year' => 2026,
                'month' => 5,
                'receipt_no' => 'LOCK-DOC-2',
            ]),
            2026,
            5,
            'closed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->deleteJson('/api/management/ea/documents/'.$documentId),
            2026,
            5,
            'closed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/hours', [
                    'date' => '2026-05-05', 'time' => '09:00', 'minutes' => 90,
                ]),
            2026,
            5,
            'closed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/warehouse', [
                    'year' => 2026, 'month' => 5, 'day' => 5,
                    'description' => 'Druckerpapier', 'supplier' => 'Bürobedarf GmbH',
                    'amount_cents' => 1250, 'receipt_no' => 'LOCK-WE-1',
                    'expense_kind' => 'Wareneinkäufe',
                ]),
            2026,
            5,
            'closed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/travel', [
                    'year' => 2026, 'month' => 5, 'receipt_no' => 'LOCK-TRIP-2',
                    'vehicle' => 'Privatauto', 'kilometres' => 30, 'passengers' => 0,
                    'country' => 'Österreich', 'days' => 1, 'meals' => 0,
                    'with_receipts' => false, 'business_share' => 80,
                ]),
            2026,
            5,
            'closed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->deleteJson('/api/management/ea/travel/'.$tripId),
            2026,
            5,
            'closed',
        );

        // Zwei Uploads (LOCK-DOC-1 und der Nachweis LOCK-TRIP-1) plus der bei
        // D-126 beim Reise-Speichern erzeugte interne Ausgabe; die signierte
        // Monatsfassung (D-124) ist Testvorbedingung und zählt nicht.
        $this->assertSame(3, EaDocument::forCurrentBrand()
            ->where('original_name', 'not like', 'Berichtigung-monthly-%')
            ->count());
        $this->assertSame(0, EaHour::forCurrentBrand()->count());
        $this->assertSame(0, EaWarehouseEntry::forCurrentBrand()->count());
        $this->assertSame(1, EaTravelTrip::forCurrentBrand()->count());
        $this->assertSame(5, EaTravelTrip::forCurrentBrand()->firstOrFail()->month);
    }

    public function test_closing_a_month_blocks_asset_and_group_writes(): void
    {
        $this->travelTo('2026-05-10 09:00:00');
        $token = $this->tokenFor();

        $assetId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload())
            ->assertCreated()
            ->json('asset.id');

        $groupId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/asset-groups', ['name' => 'Gesperrte Gruppe', 'business_share' => 60])
            ->assertCreated()
            ->json('group.id');

        // Die Entnahme des Anlageguts bucht im Kaufmonat und braucht dort
        // einen Beleg (#129).
        $this->uploadDocument($token, 2026, 5, 'LOCK-ASSET-1');

        $this->closeMonth($token, 2026, 5);

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->putJson('/api/management/ea/assets/'.$assetId, $this->assetPayload(['name' => 'Umbenannt'])),
            2026,
            5,
            'closed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->deleteJson('/api/management/ea/assets/'.$assetId),
            2026,
            5,
            'closed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->putJson('/api/management/ea/asset-groups/'.$groupId, ['name' => 'Anders', 'business_share' => 60]),
            2026,
            5,
            'closed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->deleteJson('/api/management/ea/asset-groups/'.$groupId),
            2026,
            5,
            'closed',
        );

        // Ein neues Anlagegut in den geschlossenen Monat ist ebenfalls gesperrt;
        // die fachliche Prüfung im Controller (Portal #91) bleibt die zweite
        // Schicht und nennt denselben Grund.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload([
                'name' => 'Zweites Gut',
                'invoice_no' => 'LOCK-ASSET-2',
            ]))
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Der Monat ist abgeschlossen oder signiert; in diesem Monat darf die automatische Entnahme des Anlageguts nicht neu angelegt, geändert oder gelöscht werden.');

        // Der Anlagemonat der Gruppe ist der laufende Monat und damit gesperrt.
        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/asset-groups', ['name' => 'Neue Gruppe', 'business_share' => 60]),
            2026,
            5,
            'closed',
        );

        $this->assertDatabaseHas('ea_assets', ['id' => $assetId, 'name' => 'Gesperrtes Gut']);
        $this->assertSame(1, EaAsset::forCurrentBrand()->count());

        $this->assertDatabaseHas('ea_asset_groups', ['id' => $groupId, 'name' => 'Gesperrte Gruppe']);
        $this->assertSame(1, EaAssetGroup::forCurrentBrand()->count());
    }

    public function test_a_closed_december_blocks_afa_booking(): void
    {
        $token = $this->tokenFor();
        $year = (int) now()->format('Y');

        // 100 % Betriebsanteil: das Anlegen bucht keine Entnahme, der
        // `ea_entries`-Zähler misst also nur die AfA-Buchung.
        $assetId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload([
                'purchase_date' => $year.'-05-04',
                'business_share' => 100,
            ]))
            ->assertCreated()
            ->json('asset.id');

        $this->closeMonth($token, $year, 12);

        // Die AfA landet am 31.12. — die Sperre gilt trotz offenen Mai.
        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/assets/'.$assetId.'/book-depreciation', ['year' => $year]),
            $year,
            12,
            'closed',
        );
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    public function test_a_closed_month_blocks_document_positions(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $document = EaDocument::create([
            'brand' => $brand,
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'LOCK-SPLIT',
            'original_name' => 'LOCK-SPLIT.pdf',
            'storage_path' => 'ea/'.$brand.'/LOCK-SPLIT.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'LOCK-SPLIT'),
            'total_cents' => 100000,
            'status' => 'uploaded',
        ]);

        $this->closeMonth($token, 2026, 5);

        $this->assertLocked(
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
                ]),
            2026,
            5,
            'closed',
        );
        $this->assertSame(0, EaAssetDocument::forCurrentBrand()->count());
    }

    public function test_a_group_assignment_is_blocked_by_the_locked_month_of_the_member(): void
    {
        $this->travelTo('2026-04-10 09:00:00');
        $token = $this->tokenFor();

        $groupId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/asset-groups', ['name' => 'Offene Gruppe', 'business_share' => 60])
            ->assertCreated()
            ->json('group.id');

        $assetId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload([
                'purchase_date' => '2026-05-04',
                'business_share' => 100,
            ]))
            ->assertCreated()
            ->json('asset.id');

        $this->uploadDocument($token, 2026, 5, 'LOCK-ASSET-1');

        $this->closeMonth($token, 2026, 5);

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/asset-groups/'.$groupId.'/assets', ['asset_id' => $assetId]),
            2026,
            5,
            'closed',
        );
    }

    public function test_a_closed_month_blocks_attaching_a_document_to_an_asset(): void
    {
        $this->travelTo('2026-04-10 09:00:00');
        $token = $this->tokenFor();

        // 100 % Betriebsanteil: das Anlegen bucht keine Entnahme im Mai.
        $assetId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload(['business_share' => 100]))
            ->assertCreated()
            ->json('asset.id');

        // Der Beleg liegt im Juni; der Guard muss den gesperrten Zielmonat
        // aus dem Anlagegut auflösen, nicht aus dem Beleg oder dem Body.
        $documentId = $this->uploadDocument($token, 2026, 6, 'LOCK-ATTACH-1');

        $this->closeMonth($token, 2026, 5);

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/assets/'.$assetId.'/documents', ['document_id' => $documentId]),
            2026,
            5,
            'closed',
        );

        $this->assertSame(0, EaAssetDocument::forCurrentBrand()->count());
    }

    public function test_a_closed_month_blocks_detaching_a_document_from_an_asset(): void
    {
        $this->travelTo('2026-04-10 09:00:00');
        $token = $this->tokenFor();

        $assetId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload(['business_share' => 100]))
            ->assertCreated()
            ->json('asset.id');

        $documentId = $this->uploadDocument($token, 2026, 6, 'LOCK-DETACH-1');

        // Die Verknüpfung entsteht vor dem Abschluss und muss erhalten bleiben.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/'.$assetId.'/documents', ['document_id' => $documentId])
            ->assertCreated();
        $this->assertSame(1, EaAssetDocument::forCurrentBrand()->count());

        $this->closeMonth($token, 2026, 5);

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->deleteJson('/api/management/ea/assets/'.$assetId.'/documents/'.$documentId),
            2026,
            5,
            'closed',
        );

        $this->assertSame(1, EaAssetDocument::forCurrentBrand()->count());
    }

    public function test_a_closed_month_blocks_removing_a_group_member(): void
    {
        $this->travelTo('2026-04-10 09:00:00');
        $token = $this->tokenFor();

        $groupId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/asset-groups', ['name' => 'Gruppe mit zwei Mitgliedern', 'business_share' => 60])
            ->assertCreated()
            ->json('group.id');

        $memberIds = [];
        foreach (['LOCK-MEMBER-1', 'LOCK-MEMBER-2'] as $invoiceNo) {
            $memberId = $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/assets', $this->assetPayload([
                    'invoice_no' => $invoiceNo,
                    'business_share' => 100,
                ]))
                ->assertCreated()
                ->json('asset.id');

            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/asset-groups/'.$groupId.'/assets', ['asset_id' => $memberId])
                ->assertOk();

            $memberIds[] = $memberId;
        }

        $this->closeMonth($token, 2026, 5);

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->deleteJson('/api/management/ea/asset-groups/'.$groupId.'/assets/'.$memberIds[0]),
            2026,
            5,
            'closed',
        );

        $this->assertDatabaseHas('ea_assets', [
            'id' => $memberIds[0],
            'ea_asset_group_id' => $groupId,
        ]);
        $this->assertSame(2, EaAssetGroup::findOrFail($groupId)->assets()->count());
    }

    public function test_marking_a_prepared_invoice_paid_is_guarded_by_the_payment_month(): void
    {
        $this->travelTo('2026-05-10 09:00:00');
        $token = $this->tokenFor();

        $preparationId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/invoice-preparations', [
                'invoice_number' => 'P-2026-0094-0001',
                'year' => 2026,
                'month' => 5,
                'day' => 4,
                'amount_cents' => 5000,
            ])
            ->assertCreated()
            ->json('preparation.id');

        $this->closeMonth($token, 2026, 5);

        // Die Zahlung würde im Mai buchen — der Monat ist gesperrt.
        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->putJson('/api/management/ea/invoice-preparations/'.$preparationId.'/mark-paid', ['paid_date' => '2026-05-20']),
            2026,
            5,
            'closed',
        );

        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseHas('ea_invoice_preparations', ['id' => $preparationId, 'paid_at' => null]);

        // Die Zahlung im offenen Juni bleibt möglich.
        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/invoice-preparations/'.$preparationId.'/mark-paid', ['paid_date' => '2026-06-03'])
            ->assertOk();

        $this->assertDatabaseCount('ea_entries', 1);

        // Die Zahlungsbuchung braucht vor dem Abschluss des Juni ihren Beleg (#129).
        $this->uploadDocument($token, 2026, 6, 'P-2026-0094-0001');

        // D-118: im Juni blockiert die fehlende Q2-Zahlung den Abschluss; für
        // diesen Test wird sie als 9225-Buchung mit Beleg erfasst.
        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 6,
            'day' => 30,
            'direction' => 'expense',
            'kind_type' => 'SV-Beiträge',
            'category' => 'SV-Beiträge',
            'e1a_code' => '9225',
            'business_share' => 100,
            'amount_cents' => 3885,
            'business_amount_cents' => 3885,
            'description' => 'Q2-SV-Zahlung',
            'receipt_no' => 'SV-Q2-2026',
        ]);
        $this->uploadDocument($token, 2026, 6, 'SV-Q2-2026');

        // Ein bereits bezahlter Vormerkposten ist ein idempotentes Replay ohne
        // neue Buchung und bleibt auch nach dem Abschluss des Buchungsmonats
        // erlaubt.
        $this->closeMonth($token, 2026, 6);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/invoice-preparations/'.$preparationId.'/mark-paid', ['paid_date' => '2026-06-03'])
            ->assertOk();

        $this->assertDatabaseCount('ea_entries', 2);
    }

    public function test_a_signed_month_blocks_the_same_writes(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $assetId = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->assetPayload([
                'purchase_date' => '2026-04-04',
                'invoice_no' => 'LOCK-APR-1',
            ]))
            ->assertCreated()
            ->json('asset.id');

        EaSignature::create([
            'brand' => $brand,
            'year' => 2026,
            'month' => 5,
            'provider' => 'TestSign',
            'status' => 'signed',
        ]);
        EaSignature::create([
            'brand' => $brand,
            'year' => 2026,
            'month' => 4,
            'provider' => 'TestSign',
            'status' => 'signed',
        ]);

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/entries', $this->entryPayload()),
            2026,
            5,
            'signed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/hours', [
                    'date' => '2026-05-05', 'time' => '09:00', 'minutes' => 90,
                ]),
            2026,
            5,
            'signed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/warehouse', [
                    'year' => 2026, 'month' => 5, 'day' => 5,
                    'description' => 'Druckerpapier', 'supplier' => 'Bürobedarf GmbH',
                    'amount_cents' => 1250, 'receipt_no' => 'LOCK-WE-S',
                    'expense_kind' => 'Wareneinkäufe',
                ]),
            2026,
            5,
            'signed',
        );

        $this->assertLocked(
            $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
                'file' => UploadedFile::fake()->createWithContent('beleg.pdf', '%PDF-1.4 LOCK-DOC-S'),
                'year' => 2026,
                'month' => 5,
                'receipt_no' => 'LOCK-DOC-S',
            ]),
            2026,
            5,
            'signed',
        );

        $this->assertLocked(
            $this->withHeaders($this->bearer($token))
                ->putJson('/api/management/ea/assets/'.$assetId, $this->assetPayload([
                    'purchase_date' => '2026-04-04',
                    'invoice_no' => 'LOCK-APR-1',
                ])),
            2026,
            4,
            'signed',
        );

        $this->assertSame(0, EaEntry::forCurrentBrand()->where('month', 5)->count());
        $this->assertSame(0, EaHour::forCurrentBrand()->count());
        $this->assertSame(0, EaWarehouseEntry::forCurrentBrand()->count());
        $this->assertSame(0, EaDocument::forCurrentBrand()->count());
    }

    public function test_reopening_a_closed_month_is_audited_and_unlocks_writes(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $this->closeMonth($token, 2026, 5);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/reopen', ['year' => 2026, 'month' => 5])
            ->assertOk()
            ->assertJsonPath('reopened', true)
            ->assertJsonPath('report.status', 'open')
            ->assertJsonPath('report.closed_at', null);

        $this->assertDatabaseHas('ea_monthly_reports', [
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'status' => 'open', 'closed_at' => null,
        ]);
        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'month_reopened',
            'subject_type' => 'ea_monthly_report',
        ]);
        $this->assertSame(1, EaAuditLog::where('action', 'month_reopened')->count());

        // Der Guard lässt den Monat jetzt wieder zu.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload())
            ->assertCreated();

        // Ein zweites Wiederöffnen ist ein No-Op ohne Audit.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/reopen', ['year' => 2026, 'month' => 5])
            ->assertOk()
            ->assertJsonPath('reopened', false);

        $this->assertSame(1, EaAuditLog::where('action', 'month_reopened')->count());
    }

    public function test_reopening_a_month_without_a_report_is_a_no_op(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/reopen', ['year' => 2026, 'month' => 7])
            ->assertOk()
            ->assertJsonPath('reopened', false)
            ->assertJsonPath('report', null);

        $this->assertDatabaseCount('ea_monthly_reports', 0);
        $this->assertSame(0, EaAuditLog::where('action', 'month_reopened')->count());
    }

    public function test_a_signed_month_cannot_be_reopened(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $this->closeMonth($token, 2026, 5);
        EaSignature::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5,
            'provider' => 'TestSign', 'status' => 'signed', 'signed_at' => now(),
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/month/reopen', ['year' => 2026, 'month' => 5])
            ->assertUnprocessable()
            ->assertJsonPath('locked', 'signed');

        // Die Signatur bleibt der Nachweis: der Monat bleibt geschlossen.
        $this->assertDatabaseHas('ea_monthly_reports', [
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'status' => 'closed',
        ]);
        $this->assertSame(0, EaAuditLog::where('action', 'month_reopened')->count());
    }

    public function test_signature_capture_stays_available_in_a_closed_month(): void
    {
        $token = $this->tokenFor();

        $this->closeMonth($token, 2026, 7);

        // Der Monat ist leer und damit vollständig; die Signatur ist der
        // Nachweis und darf trotz Abschluss erfasst werden.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', [
                'year' => 2026,
                'month' => 7,
                'provider' => 'TestSign',
                'status' => 'signed',
            ])
            ->assertOk()
            ->assertJsonPath('signature.status', 'signed');

        $this->assertSame(1, EaSignature::forCurrentBrand()->count());
    }

    public function test_open_months_and_reference_endpoints_remain_writable(): void
    {
        $token = $this->tokenFor();

        // Ein offener Monatsdatensatz ist keine Sperre.
        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'status' => 'open',
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload())
            ->assertCreated();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', [
                'date' => '2026-05-05', 'time' => '09:00', 'minutes' => 90,
            ])
            ->assertCreated();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', [
                'year' => 2026, 'month' => 5, 'day' => 5,
                'description' => 'Druckerpapier', 'supplier' => 'Bürobedarf GmbH',
                'amount_cents' => 1250, 'receipt_no' => 'OPEN-WE-1',
                'expense_kind' => 'Wareneinkäufe',
            ])
            ->assertCreated();

        $this->uploadDocument($token, 2026, 5, 'LOCK-1');

        // Berechnungen sind monatsunabhängig und bleiben erreichbar.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/vat/calc', [
                'year' => 2026, 'month' => 5,
            ])
            ->assertOk();
    }

    public function test_a_lock_of_another_brand_does_not_block_this_brand(): void
    {
        $token = $this->tokenFor();

        EaMonthlyReport::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026,
            'month' => 5,
            'status' => 'closed',
            'closed_at' => now(),
        ]);
        EaSignature::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026,
            'month' => 5,
            'provider' => 'FremdSign',
            'status' => 'signed',
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->entryPayload())
            ->assertCreated();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/hours', [
                'date' => '2026-05-05', 'time' => '09:00', 'minutes' => 60,
            ])
            ->assertCreated();

        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertSame(1, EaHour::forCurrentBrand()->count());
    }
}
