<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Services\Ea\EaInvoiceMarkerService;
use App\Services\OfferTokenService;
use App\Support\BrandRegistry;
use Carbon\Carbon;
use Tests\TestCase;

/** EAR · Rechnungsmarker ohne PDF-Signaturprüfung. */
class EaInvoiceMarkerServiceTest extends TestCase
{
    private const PDF = "%PDF-1.4 invoice\n%%EOF";

    private EaInvoiceMarkerService $markers;

    protected function setUp(): void
    {
        parent::setUp();

        $this->markers = app(EaInvoiceMarkerService::class);
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();

        parent::tearDown();
    }

    public function test_marker_is_appended_without_changing_the_original_bytes(): void
    {
        $marker = $this->markers->issue('rp', 'R-2026-1', '2026-04-14', 14900);
        $marked = $this->markers->append(self::PDF, $marker);

        $this->assertSame(self::PDF.$marker, $marked);
        $this->assertStringStartsWith("\n%EAINVOICE:", $marker);
        $this->assertStringEndsWith("%\n", $marker);
    }

    public function test_extract_round_trips_all_claims_in_whole_cents(): void
    {
        $marked = $this->markers->append(
            self::PDF,
            $this->markers->issue('rp', 'R-2026-2', '2026-04-14', 14900),
        );

        $payload = $this->markers->extract($marked);

        $this->assertIsArray($payload);
        $this->assertSame('manual_invoice', $payload['doc_type']);
        $this->assertSame('rp', $payload['brand']);
        $this->assertSame('R-2026-2', $payload['invoice_number']);
        $this->assertSame('2026-04-14', $payload['date']);
        $this->assertSame(14900, $payload['amount_cents']);
        $this->assertIsInt($payload['amount_cents']);
        $this->assertIsString($payload['jti']);
        $this->assertNotSame('', $payload['jti']);
    }

    public function test_extract_preserves_large_whole_cent_amounts_without_float_conversion(): void
    {
        $amount = 2_147_483_647;

        $marked = $this->markers->append(
            self::PDF,
            $this->markers->issue('rp', 'R-2026-3', '2026-04-14', $amount),
        );

        $payload = $this->markers->extract($marked);

        $this->assertIsArray($payload);
        $this->assertSame($amount, $payload['amount_cents']);
    }

    public function test_extract_rejects_tampered_and_expired_markers(): void
    {
        $marked = $this->markers->append(
            self::PDF,
            $this->markers->issue('rp', 'R-2026-4', '2026-04-14', 5000),
        );

        $this->assertNull($this->markers->extract(self::PDF));

        preg_match(EaInvoiceMarkerService::MARKER_PATTERN, $marked, $matches, PREG_OFFSET_CAPTURE);
        [$token, $offset] = $matches[1];
        $last = substr($token, -1);
        $tampered = substr_replace($marked, $last === 'A' ? 'B' : 'A', $offset + strlen($token) - 1, 1);

        $this->assertNull($this->markers->extract($tampered));

        Carbon::setTestNow('2026-01-01 12:00:00');
        $marker = $this->markers->issue('rp', 'R-2026-5', '2026-01-01', 5000);
        Carbon::setTestNow('2040-01-01 12:00:00');

        $this->assertNull($this->markers->extract($this->markers->append(self::PDF, $marker)));
    }

    public function test_an_offer_jwt_is_never_accepted_as_an_invoice_marker(): void
    {
        $offerToken = app(OfferTokenService::class)->issue(['customer_name' => 'Angebot']);

        $this->assertNull($this->markers->extract("%OFFER_JWT:{$offerToken}%"));
        $this->assertNull($this->markers->extract($this->wrap($offerToken)));
        $this->assertSame('marker_foreign', $this->markers->diagnose($this->wrap($offerToken), 'rp'));
    }

    public function test_extract_for_brand_rejects_a_foreign_brand(): void
    {
        $marked = $this->markers->append(
            self::PDF,
            $this->markers->issue('rp', 'R-2026-6', '2026-04-14', 5000),
        );

        $this->assertNull($this->markers->extractForBrand($marked, 'srp'));
        $this->assertSame('rp', $this->markers->extractForBrand($marked, 'rp')['brand']);
        $this->assertSame(BrandRegistry::currentId(), 'rp');
    }

    public function test_diagnose_names_missing_modified_foreign_and_payload_invalid(): void
    {
        $marked = $this->markers->append(
            self::PDF,
            $this->markers->issue('rp', 'R-2026-7', '2026-04-14', 5000),
        );

        $this->assertSame('marker_missing', $this->markers->diagnose(self::PDF, 'rp'));

        preg_match(EaInvoiceMarkerService::MARKER_PATTERN, $marked, $matches, PREG_OFFSET_CAPTURE);
        [$token, $offset] = $matches[1];
        $last = substr($token, -1);
        $tampered = substr_replace($marked, $last === 'A' ? 'B' : 'A', $offset + strlen($token) - 1, 1);

        $this->assertSame('marker_modified', $this->markers->diagnose($tampered, 'rp'));

        $foreignBrand = $this->markers->append(
            self::PDF,
            $this->markers->issue('srp', 'R-2026-7', '2026-04-14', 5000),
        );
        $this->assertSame('marker_foreign', $this->markers->diagnose($foreignBrand, 'rp'));

        $invalidPayload = $this->wrap(app(OfferTokenService::class)->issue([
            'doc_type' => 'manual_invoice',
            'brand' => 'rp',
            'invoice_number' => 'R-2026-7',
            'date' => '2026-04-31',
            'amount_cents' => 5000,
            'jti' => 'test-jti',
        ]));
        $this->assertSame('payload_invalid', $this->markers->diagnose($invalidPayload, 'rp'));
    }

    public function test_extract_rejects_structurally_invalid_claims(): void
    {
        $base = [
            'doc_type' => 'manual_invoice',
            'brand' => 'rp',
            'invoice_number' => 'R-2026-8',
            'date' => '2026-04-14',
            'amount_cents' => 5000,
            'jti' => 'test-jti',
        ];

        foreach ([
            ['date' => '14.04.2026'],
            ['date' => '2026-04-31'],
            ['amount_cents' => 0],
            ['amount_cents' => -1],
            ['amount_cents' => 2_147_483_648],
            ['amount_cents' => 5000.5],
            ['invoice_number' => ''],
            ['jti' => ''],
        ] as $override) {
            $token = app(OfferTokenService::class)->issue([...$base, ...$override]);

            $this->assertNull($this->markers->extract($this->wrap($token)), json_encode($override));
        }
    }

    public function test_extract_prefers_the_last_marker_over_an_earlier_decoy(): void
    {
        $real = $this->markers->issue('rp', 'R-2026-9', '2026-04-14', 7500);

        // Ein ungültiger kopierter Marker im frei gestalteten PDF-Text darf den
        // angehängten Marker nicht verdecken.
        $marked = $this->markers->append(self::PDF."\n%EAINVOICE:not-a-valid-token%\n", $real);
        $payload = $this->markers->extract($marked);

        $this->assertIsArray($payload);
        $this->assertSame('R-2026-9', $payload['invoice_number']);
        $this->assertSame(7500, $payload['amount_cents']);

        // Auch ein gültiger, aber fremder Marker früher im Text verliert gegen
        // den zuletzt angehängten Marker.
        $decoy = $this->markers->issue('srp', 'R-2026-10', '2026-04-14', 100);
        $marked = $this->markers->append(self::PDF."\n%EAINVOICE:{$decoy}%\n", $real);
        $payload = $this->markers->extract($marked);

        $this->assertIsArray($payload);
        $this->assertSame('R-2026-9', $payload['invoice_number']);
        $this->assertSame(7500, $payload['amount_cents']);
    }

    private function wrap(string $token): string
    {
        return $this->markers->append(self::PDF, "\n%EAINVOICE:{$token}%\n");
    }
}
