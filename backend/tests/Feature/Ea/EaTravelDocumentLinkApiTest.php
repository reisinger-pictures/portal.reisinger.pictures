<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Models\EaTravelTrip;
use App\Support\BrandRegistry;
use Illuminate\Testing\TestResponse;

/**
 * Issue #305: die optionale Belegdatei einer Reise ist eine eigene,
 * brand-scoped Verknüpfung. Die Belegnummer der Reise bleibt ihre eigene,
 * eindeutige Geschäftsreferenz und wird aus keinem OCR-Wert vorbelegt.
 */
class EaTravelDocumentLinkApiTest extends EaBookkeepingTestCase
{
    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'year' => 2026,
            'month' => 5,
            'vehicle' => 'Privatauto',
            'kilometres' => 120,
            'passengers' => 1,
            'country' => 'Österreich',
            'purpose' => 'Geschäftlich',
            'days' => 2,
            'meals' => 1,
            'with_receipts' => true,
            'business_share' => 80,
        ], $overrides);
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function document(array $overrides = []): EaDocument
    {
        $name = 'beleg-'.bin2hex(random_bytes(6));

        return EaDocument::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'LIEFERANT-RECHNUNG-'.$name,
            'original_name' => $name.'.pdf',
            'storage_path' => 'ea/test/'.$name.'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 128,
            'sha256' => hash('sha256', $name),
            'status' => 'uploaded',
        ], $overrides));
    }

    private function store(string $token, array $overrides = []): TestResponse
    {
        return $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $this->payload($overrides));
    }

    private function dirtiedCount(int $year, int $month): int
    {
        return EaAuditLog::forCurrentBrand()
            ->where('action', 'month_dirtied')
            ->get()
            ->filter(static function (EaAuditLog $log) use ($year, $month): bool {
                $payload = is_array($log->payload) ? $log->payload : [];

                return (int) ($payload['year'] ?? 0) === $year && (int) ($payload['month'] ?? 0) === $month;
            })
            ->count();
    }

    public function test_store_links_an_uploaded_document_only_when_explicitly_supplied(): void
    {
        $token = $this->tokenFor();
        $document = $this->document();

        $created = $this->store($token, [
            'receipt_no' => 'R-REISE-LINK-1',
            'document_id' => $document->id,
        ])->assertCreated()->json('trip');

        $this->assertSame($document->id, $created['document_id']);
        $this->assertSame($document->original_name, $created['document_name']);
        // Die OCR-/Lieferanten-Rechnungsnummer wird nie zur Reise-Belegnummer.
        $this->assertSame('R-REISE-LINK-1', $created['receipt_no']);
        $this->assertNotSame($document->receipt_no, $created['receipt_no']);
        $this->assertDatabaseHas('ea_travel_trips', [
            'id' => $created['id'],
            'brand' => BrandRegistry::currentId(),
            'document_id' => $document->id,
        ]);
        $this->assertDatabaseHas('ea_audit_logs', [
            'subject_type' => 'ea_travel_trip',
            'subject_id' => $created['id'],
            'action' => 'created',
        ]);

        // Ohne ausdrückliche ID bleibt eine Reise unverknüpft.
        $plain = $this->store($token, ['receipt_no' => 'R-REISE-LINK-2'])
            ->assertCreated()
            ->json('trip');
        $this->assertNull($plain['document_id']);
        $this->assertNull($plain['document_name']);
    }

    public function test_document_link_requires_authentication(): void
    {
        $document = $this->document();

        $this->postJson('/api/management/ea/travel', $this->payload([
            'document_id' => $document->id,
        ]))->assertUnauthorized();

        $trip = EaTravelTrip::create(array_merge($this->payload([
            'receipt_no' => 'R-REISE-LINK-AUTH',
        ]), [
            'brand' => BrandRegistry::currentId(),
            'kilometre_cents' => 100,
            'day_cents' => 0,
            'night_cents' => 0,
            'total_cents' => 100,
            'business_cents' => 100,
        ]));

        $this->putJson("/api/management/ea/travel/{$trip->id}/document", [
            'document_id' => null,
        ])->assertUnauthorized();
    }

    public function test_a_document_of_another_brand_is_not_linkable(): void
    {
        $token = $this->tokenFor();
        $foreign = $this->document(['brand' => self::OTHER_BRAND]);

        $this->store($token, [
            'receipt_no' => 'R-REISE-LINK-FOREIGN-DOC',
            'document_id' => $foreign->id,
        ])->assertUnprocessable()
            ->assertJsonPath('message', 'Die Belegdatei wurde nicht gefunden.');

        $this->assertDatabaseCount('ea_travel_trips', 0);
    }

    public function test_a_trip_of_another_brand_cannot_be_relinked(): void
    {
        $token = $this->tokenFor();
        $document = $this->document();
        $trip = EaTravelTrip::create(array_merge($this->payload([
            'receipt_no' => 'R-REISE-LINK-OWN',
        ]), [
            'brand' => BrandRegistry::currentId(),
            'document_id' => $document->id,
            'kilometre_cents' => 100,
            'day_cents' => 0,
            'night_cents' => 0,
            'total_cents' => 100,
            'business_cents' => 100,
        ]));
        $foreign = EaTravelTrip::create(array_merge($this->payload([
            'receipt_no' => 'R-REISE-LINK-FOREIGN-TRIP',
        ]), [
            'brand' => self::OTHER_BRAND,
            'kilometre_cents' => 100,
            'day_cents' => 0,
            'night_cents' => 0,
            'total_cents' => 100,
            'business_cents' => 100,
        ]));

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/travel/{$foreign->id}/document", [
                'document_id' => null,
            ])
            ->assertNotFound();

        $this->assertSame($document->id, $trip->fresh()->document_id);
    }

    public function test_document_year_and_month_must_match_the_trip(): void
    {
        $token = $this->tokenFor();
        $wrongYear = $this->document(['year' => 2025]);
        $wrongMonth = $this->document(['month' => 4]);
        $message = 'Die Belegdatei muss aus demselben Jahr und Monat wie die Reise stammen.';

        $this->store($token, ['document_id' => $wrongYear->id])
            ->assertUnprocessable()
            ->assertJsonPath('message', $message);
        $this->store($token, ['document_id' => $wrongMonth->id])
            ->assertUnprocessable()
            ->assertJsonPath('message', $message);

        $this->assertDatabaseCount('ea_travel_trips', 0);
    }

    public function test_a_missing_document_is_rejected(): void
    {
        $token = $this->tokenFor();

        $this->store($token, ['document_id' => 999999])
            ->assertUnprocessable()
            ->assertJsonPath('message', 'Die Belegdatei wurde nicht gefunden.');

        $this->assertDatabaseCount('ea_travel_trips', 0);
    }

    public function test_only_uploaded_pdf_and_image_documents_can_be_linked(): void
    {
        $token = $this->tokenFor();
        $text = $this->document(['mime_type' => 'text/plain']);

        $this->store($token, ['document_id' => $text->id])
            ->assertUnprocessable()
            ->assertJsonPath('message', 'Für die Verknüpfung sind nur PDF-, PNG- und JPEG-Belege zulässig.');

        $this->assertDatabaseCount('ea_travel_trips', 0);

        foreach (['image/png', 'image/jpeg'] as $mime) {
            $image = $this->document(['mime_type' => $mime]);
            $this->store($token, ['document_id' => $image->id])->assertCreated();
        }
    }

    public function test_a_document_is_never_silently_moved_to_another_trip(): void
    {
        $token = $this->tokenFor();
        $document = $this->document();

        $first = $this->store($token, [
            'receipt_no' => 'R-REISE-LINK-FIRST',
            'document_id' => $document->id,
        ])->assertCreated()->json('trip');

        $this->store($token, [
            'receipt_no' => 'R-REISE-LINK-SECOND',
            'document_id' => $document->id,
        ])->assertUnprocessable()
            ->assertJsonPath('message', 'Diese Belegdatei ist bereits einer anderen Reise zugeordnet.');

        $this->assertSame($document->id, $first['document_id']);
        $this->assertDatabaseCount('ea_travel_trips', 1);
    }

    public function test_replacing_and_clearing_a_link_require_an_explicit_write(): void
    {
        $token = $this->tokenFor();
        $first = $this->document();
        $second = $this->document();

        $trip = $this->store($token, [
            'receipt_no' => 'R-REISE-LINK-REPLACE',
            'document_id' => $first->id,
        ])->assertCreated()->json('trip');

        // Ein leerer Body darf keine bestehende Verknüpfung löschen.
        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/travel/{$trip['id']}/document", [])
            ->assertUnprocessable();
        $this->assertSame($first->id, EaTravelTrip::findOrFail($trip['id'])->document_id);

        $replaced = $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/travel/{$trip['id']}/document", [
                'document_id' => $second->id,
            ])
            ->assertOk()
            ->json('trip');
        $this->assertSame($second->id, $replaced['document_id']);
        $this->assertSame('R-REISE-LINK-REPLACE', $replaced['receipt_no']);

        $cleared = $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/travel/{$trip['id']}/document", [
                'document_id' => null,
            ])
            ->assertOk()
            ->json('trip');
        $this->assertNull($cleared['document_id']);
        $this->assertNull($cleared['document_name']);
        $this->assertSame('R-REISE-LINK-REPLACE', $cleared['receipt_no']);

        // Nach dem ausdrücklichen Entfernen ist die Datei wieder frei.
        $this->store($token, [
            'receipt_no' => 'R-REISE-LINK-REUSE',
            'document_id' => $second->id,
        ])->assertCreated();
    }

    /**
     * D-136: Verknüpfen, Ersetzen und Entfernen bleibt auch nach Abschluss
     * bzw. Signatur erlaubt. Der Guard löst den Zielmonat weiter aus der Reise
     * (nicht aus dem Body) und markiert ihn dirty — aber nur, wenn eine
     * wirksame Nachweis-PDF existiert. Eine reine Signaturerfassung ohne
     * gespeicherte Monats-PDF ist kein Nachweis.
     */
    public function test_linking_relinking_and_clearing_in_closed_or_signed_months_marks_only_proven_months_dirty(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $linkedDocument = $this->document();
        $freeDocument = $this->document();
        $replacementDocument = $this->document();
        $juneDocument = $this->document(['month' => 6]);

        // Eine Reise ohne und eine mit bestehender Verknüpfung: der Guard muss
        // beide Richtungen aus der Reise auflösen, nicht aus dem Body.
        $unlinked = $this->store($token, ['receipt_no' => 'R-LOCK-DOC-UNLINKED'])
            ->assertCreated()->json('trip');
        $linked = $this->store($token, [
            'receipt_no' => 'R-LOCK-DOC-LINKED',
            'document_id' => $linkedDocument->id,
        ])->assertCreated()->json('trip');
        $signedTrip = $this->store($token, [
            'month' => 6,
            'receipt_no' => 'R-LOCK-DOC-SIGNED',
        ])->assertCreated()->json('trip');

        $this->signedMonthlyPdf(2026, 5);
        EaMonthlyReport::create([
            'brand' => $brand,
            'year' => 2026,
            'month' => 5,
            'status' => 'closed',
            'closed_at' => now(),
        ]);
        EaSignature::create([
            'brand' => $brand,
            'year' => 2026,
            'month' => 6,
            'provider' => 'TestSign',
            'status' => 'signed',
        ]);

        $first = $this->withHeaders($this->bearer($token))->putJson(
            "/api/management/ea/travel/{$unlinked['id']}/document",
            ['document_id' => $freeDocument->id],
        )->assertOk()->json('trip');
        $this->assertSame($freeDocument->id, $first['document_id']);

        $replaced = $this->withHeaders($this->bearer($token))->putJson(
            "/api/management/ea/travel/{$linked['id']}/document",
            ['document_id' => $replacementDocument->id],
        )->assertOk()->json('trip');
        $this->assertSame($replacementDocument->id, $replaced['document_id']);

        $cleared = $this->withHeaders($this->bearer($token))->putJson(
            "/api/management/ea/travel/{$linked['id']}/document",
            ['document_id' => null],
        )->assertOk()->json('trip');
        $this->assertNull($cleared['document_id']);

        $june = $this->withHeaders($this->bearer($token))->putJson(
            "/api/management/ea/travel/{$signedTrip['id']}/document",
            ['document_id' => $juneDocument->id],
        )->assertOk()->json('trip');
        $this->assertSame($juneDocument->id, $june['document_id']);

        $report = EaMonthlyReport::forCurrentBrand()->where('year', 2026)->where('month', 5)->firstOrFail();
        $this->assertSame('open', (string) $report->status);
        $this->assertNull($report->closed_at);
        // Idempotent pro Dirty-Episode: drei Mai-Änderungen → ein Audit.
        $this->assertSame(1, $this->dirtiedCount(2026, 5));
        $this->assertSame(0, $this->dirtiedCount(2026, 6));
    }

    public function test_an_open_month_still_allows_linking_relinking_and_clearing_the_trip_document(): void
    {
        $token = $this->tokenFor();

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'status' => 'open',
        ]);

        $first = $this->document();
        $second = $this->document();
        $trip = $this->store($token, ['receipt_no' => 'R-LOCK-DOC-OPEN'])
            ->assertCreated()->json('trip');

        $linked = $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/travel/{$trip['id']}/document", ['document_id' => $first->id])
            ->assertOk()->json('trip');
        $this->assertSame($first->id, $linked['document_id']);

        $replaced = $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/travel/{$trip['id']}/document", ['document_id' => $second->id])
            ->assertOk()->json('trip');
        $this->assertSame($second->id, $replaced['document_id']);

        $cleared = $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/travel/{$trip['id']}/document", ['document_id' => null])
            ->assertOk()->json('trip');
        $this->assertNull($cleared['document_id']);
    }

    public function test_receipt_number_semantics_are_unchanged_when_a_document_is_linked(): void
    {
        $token = $this->tokenFor();
        $document = $this->document();

        $explicit = $this->store($token, [
            'receipt_no' => 'KUNDE-2026-LINK',
            'document_id' => $document->id,
        ])->assertCreated()->json();
        $this->assertSame('KUNDE-2026-LINK', $explicit['trip']['receipt_no']);
        $this->assertSame('KUNDE-2026-LINK', $explicit['receipt_no']);

        $this->store($token, [
            'receipt_no' => 'KUNDE-2026-LINK',
            'document_id' => $this->document()->id,
        ])->assertUnprocessable()
            ->assertJsonPath('message', 'Diese Belegnummer ist bereits für eine andere Reise vergeben.');

        $generated = $this->store($token, [
            'document_id' => $this->document()->id,
        ])->assertCreated()->json('trip');
        $this->assertMatchesRegularExpression('/^A-2026-\d{3}$/', $generated['receipt_no']);
    }
}
