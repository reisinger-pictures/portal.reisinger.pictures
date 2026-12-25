<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Services\Ea\EaReceiptOcrService;
use GdImage;
use PHPUnit\Framework\TestCase;
use RuntimeException;

final class EaReceiptOcrServiceTest extends TestCase
{
    private EaReceiptOcrService $service;

    protected function setUp(): void
    {
        parent::setUp();
        $this->service = new EaReceiptOcrService;
    }

    public function test_the_printed_receipt_number_is_read_as_an_external_hint(): void
    {
        self::assertSame('R-2026-42', $this->service->externalReceiptNo("Musterfirma\nBeleg Nr: R-2026-42"));
        self::assertSame('INV-2026-7', $this->service->externalReceiptNo('Invoice No: INV-2026-7'));
        self::assertSame('CN-77', $this->service->externalReceiptNo('Credit Note No: CN-77'));
        self::assertNull($this->service->externalReceiptNo('keine Nummer im Text'));
    }

    public function test_the_supplier_suggestion_uses_an_explicit_label_first(): void
    {
        self::assertSame('Muster GmbH', $this->service->supplier("Lieferant: Muster GmbH\nMusterstraße 1\n12345 Musterstadt"));
        self::assertSame('Beispiel AG', $this->service->supplier('Verkäufer: Beispiel AG · Weg 2 · 54321 Stadt'));
        self::assertSame('Solo Handel', $this->service->supplier('Firma - Solo Handel'));
    }

    public function test_the_supplier_suggestion_falls_back_to_a_legal_form_in_the_header(): void
    {
        self::assertSame('Kanzlei Müller GmbH', $this->service->supplier("Kanzlei Müller GmbH\nWeg 2\n54321 Stadt\nRechnung"));
        self::assertSame('Papierhaus AG', $this->service->supplier("Papierhaus AG · Ring 1 · 10115 Berlin\nRechnung Nr. 7"));
    }

    public function test_the_supplier_suggestion_never_guesses_from_labels_dates_or_addresses(): void
    {
        self::assertNull($this->service->supplier("Rechnung\n15.05.2026\nGesamt 38,85 €"));
        self::assertNull($this->service->supplier("Musterstraße 1\n12345 Musterstadt\nGesamt 38,85 €"));
        self::assertNull($this->service->supplier("Ansprechpartner: Adam GmbH\nGesamt 38,85 €"));
        self::assertNull($this->service->supplier(''));
        // Die Analyse trägt den Vorschlag additiv neben den Bestandswerten.
        $analysis = $this->service->analysis("Lieferant: Muster GmbH\nGesamt 38,85 €", 3885, null);
        self::assertSame('Muster GmbH', $analysis['supplier']);
        self::assertSame(3885, $analysis['amount_cents']);
    }

    public function test_the_document_date_ignores_an_impossible_day(): void
    {
        self::assertSame('2026-05-15', $this->service->documentDate('Rechnung vom 15.05.2026'));
        self::assertNull($this->service->documentDate('31.02.2026'));
    }

    public function test_german_and_us_amounts_become_whole_cents(): void
    {
        $cases = [
            'Gesamt 1.234,56 €' => 123456,
            'Gesamt 1234,56' => 123456,
            'Gesamt 1 234,56' => 123456,
            'Gesamt 1,234.56' => 123456,
            'Rabatt -12,34' => -1234,
            'Rabatt 12,34-' => -1234,
            'Rabatt (12,34)' => -1234,
        ];

        foreach ($cases as $text => $cents) {
            $amounts = $this->service->scanAmounts($text);
            self::assertSame($cents, $amounts[0]['cents'] ?? null, $text);
        }
    }

    public function test_scan_offsets_are_byte_offsets_into_the_given_text(): void
    {
        $text = 'Bäckerei: Gesamt 1.234,56 €';
        $amount = $this->service->scanAmounts($text)[0];

        self::assertSame(strpos($text, '1.234'), $amount['start']);
        self::assertSame('1.234,56', substr($text, $amount['start'], $amount['end'] - $amount['start']));
    }

    public function test_a_date_is_not_read_as_an_amount(): void
    {
        $amounts = $this->service->scanAmounts("Gesamt 42,50 €\n02.06.2026");

        self::assertCount(1, $amounts);
        self::assertSame(4250, $amounts[0]['cents']);
    }

    public function test_labels_give_the_role_and_a_credit_note_becomes_negative(): void
    {
        $roles = [];
        foreach ($this->service->scanAmounts("Nettobetrag 100,00\nUSt 19 % 19,00\nGesamt 119,00") as $amount) {
            $roles[] = $amount['role'];
        }
        self::assertSame(['net', 'tax', 'total'], $roles);

        $credit = $this->service->scanAmounts('Gutschrift 50,00')[0];
        self::assertSame(-5000, $credit['cents']);
        self::assertSame('position', $credit['role']);
    }

    public function test_a_labeled_total_confirms_the_draft(): void
    {
        $text = "Musterfirma\nBeleg Nr: SV-1\n15.05.2026\nGesamt 38,85 €";

        $analysis = $this->service->analysis($text, 3885, null);

        self::assertSame('ok', $analysis['status']);
        self::assertNull($analysis['reason']);
        self::assertSame(3885, $analysis['amount_cents']);
        self::assertSame('SV-1', $analysis['external_receipt_no']);
        self::assertSame('2026-05-15', $analysis['date']);
        self::assertSame('total', $analysis['candidates'][0]['role']);
        self::assertTrue($analysis['candidates'][0]['matches_draft']);
    }

    public function test_a_different_total_is_a_deviation_with_both_values(): void
    {
        $analysis = $this->service->analysis('Gesamt 99,00 €', 3885, null);

        self::assertSame('deviation', $analysis['status']);
        self::assertSame(9900, $analysis['amount_cents']);
        self::assertFalse($analysis['candidates'][0]['matches_draft']);
    }

    public function test_a_date_mismatch_turns_a_matching_amount_into_a_deviation(): void
    {
        $analysis = $this->service->analysis('Gesamt 38,85 € am 15.05.2026', 3885, '2026-06-01');

        self::assertSame('deviation', $analysis['status']);
        self::assertSame('Das erkannte Datum weicht vom Entwurf ab.', $analysis['reason']);
    }

    public function test_two_positions_are_compared_as_sum_and_difference(): void
    {
        $sum = $this->service->analysis("Posten A 20,00\nPosten B 18,85", 3885, null);
        self::assertSame('ok', $sum['status']);
        self::assertSame(3885, $sum['amount_cents']);
        self::assertTrue($sum['candidates'][0]['matches_draft']);
        self::assertTrue($sum['candidates'][1]['matches_draft']);

        $difference = $this->service->analysis("Posten A 50,00\nPosten B 11,15", 3885, null);
        self::assertSame('ok', $difference['status']);
        self::assertSame(3885, $difference['amount_cents']);

        $reverse = $this->service->analysis("Posten A 11,15\nPosten B 50,00", 3885, null);
        self::assertSame('ok', $reverse['status']);
        self::assertSame(3885, $reverse['amount_cents']);
    }

    public function test_two_positive_positions_never_match_two_variants_at_once(): void
    {
        // 10,00 + 10,00 = 20,00 und 10,00 - 10,00 = 0,00: nur die Summe passt.
        $analysis = $this->service->analysis("Posten A 10,00\nPosten B 10,00", 2000, null);

        self::assertSame('ok', $analysis['status']);
        self::assertSame(2000, $analysis['amount_cents']);
    }

    public function test_an_ambiguous_match_stays_unclear(): void
    {
        // Mit a = 10,00 und b = 10,00 sind a-b und |a|-|b| beide 0,00 — aber
        // als Wert derselbe; unterschiedliche Treffer entstehen bei a+b==a-b
        // nur mit b=0, deshalb hier der ehrliche Mehrdeutigkeitsfall über zwei
        // gleichwertige Gesamtbeträge.
        $analysis = $this->service->analysis("Gesamt 10,00\nGesamt 10,00", 1000, null);

        self::assertSame('unclear', $analysis['status']);
        self::assertSame('Mehrere Gesamtbeträge im Beleg erkannt — bitte manuell prüfen.', $analysis['reason']);
    }

    public function test_a_receipt_without_a_total_and_more_than_two_positions_stays_unclear(): void
    {
        $analysis = $this->service->analysis("A 10,00\nB 20,00\nC 30,00", 6000, null);

        self::assertSame('unclear', $analysis['status']);
        self::assertSame('Kein Gesamtbetrag im Beleg erkannt — bitte manuell prüfen.', $analysis['reason']);
        self::assertSame([], array_filter($analysis['candidates'], static fn (array $c) => $c['matches_draft']));
    }

    public function test_a_receipt_without_an_amount_is_unclear(): void
    {
        $analysis = $this->service->analysis('nur Text, kein Betrag', 3885, null);

        self::assertSame('unclear', $analysis['status']);
        self::assertSame('Kein Betrag im Beleg erkannt.', $analysis['reason']);
        self::assertNull($analysis['amount_cents']);
    }

    public function test_without_a_draft_nothing_is_confirmed(): void
    {
        $analysis = $this->service->analysis('Gesamt 10,00', null, null);

        self::assertSame('unclear', $analysis['status']);
        self::assertSame('Kein Entwurf zum Vergleich hinterlegt.', $analysis['reason']);
        self::assertSame(1000, $analysis['amount_cents']);
    }

    public function test_a_credit_note_stays_negative_and_does_not_confirm_a_positive_draft(): void
    {
        $analysis = $this->service->analysis('Credit Note No: CN-9, Total 19,00', 1900, null);

        self::assertSame('position', $analysis['candidates'][0]['role']);
        self::assertSame(-1900, $analysis['candidates'][0]['cents']);
        self::assertSame('deviation', $analysis['status']);
    }

    public function test_layout_text_wins_and_skips_rasterisation(): void
    {
        $seen = [];
        $service = new EaReceiptOcrService(
            static function (string $bytes) use (&$seen): string {
                $seen['runner'] = true;

                return 'unreachable';
            },
            static function (string $bytes) use (&$seen): array {
                $seen['rasteriser'] = true;

                return ['png' => "\x89PNG", 'failure' => null];
            },
            static function (string $bytes) use (&$seen): string {
                $seen['layout'] = $bytes;

                return "Gesamt 38,85 €\n02.06.2026";
            },
        );

        $inspection = $service->inspectPdf('%PDF-1.7 sv-abbuchung');

        self::assertSame('%PDF-1.7 sv-abbuchung', $seen['layout']);
        self::assertArrayNotHasKey('rasteriser', $seen);
        self::assertArrayNotHasKey('runner', $seen);
        self::assertSame("Gesamt 38,85 €\n02.06.2026", $inspection['text']);
        self::assertNull($inspection['failure']);
    }

    public function test_an_empty_layout_falls_back_to_raster_and_tesseract(): void
    {
        $seen = [];
        $service = new EaReceiptOcrService(
            static function (string $bytes) use (&$seen): string {
                $seen['runner'] = $bytes;

                return 'Gesamt 38,85 €';
            },
            static function (string $bytes) use (&$seen): array {
                $seen['rasteriser'] = $bytes;

                return ['png' => "\x89PNG raster page 1", 'failure' => null];
            },
            static fn (string $bytes): ?string => "  \n ",
        );

        $inspection = $service->inspectPdf('%PDF-1.7 scan');

        self::assertSame('%PDF-1.7 scan', $seen['rasteriser']);
        self::assertSame("\x89PNG raster page 1", $seen['runner']);
        self::assertSame('Gesamt 38,85 €', $inspection['text']);
    }

    public function test_a_form_feed_only_layout_falls_back_to_raster_and_tesseract(): void
    {
        $seen = [];
        $service = new EaReceiptOcrService(
            static function (string $bytes) use (&$seen): string {
                $seen['runner'] = $bytes;

                return 'Max Mustermann 01.01.1990';
            },
            static function (string $bytes) use (&$seen): array {
                $seen['rasteriser'] = $bytes;

                return ['png' => "\x89PNG page 1", 'failure' => null];
            },
            // Image-only PDF: pdftotext -layout emits a bare form feed.
            static fn (string $bytes): ?string => "\f",
        );

        $inspection = $service->inspectPdf('%PDF-1.7 image-only');

        self::assertSame('%PDF-1.7 image-only', $seen['rasteriser']);
        self::assertSame("\x89PNG page 1", $seen['runner']);
        self::assertSame('Max Mustermann 01.01.1990', $inspection['text']);
        self::assertNull($inspection['failure']);
    }

    public function test_pdf_ocr_reports_a_missing_raster_tool(): void
    {
        $service = new EaReceiptOcrService(
            static fn (string $bytes): string => 'unreachable',
            static fn (string $bytes): array => ['png' => null, 'failure' => 'raster'],
            static fn (string $bytes): ?string => null,
        );

        self::assertSame(['text' => null, 'failure' => 'raster'], $service->inspectPdf('%PDF-1.7 verschlüsselt'));
    }

    public function test_pdf_ocr_reports_a_too_large_raster(): void
    {
        $service = new EaReceiptOcrService(
            static fn (string $bytes): string => 'unreachable',
            static fn (string $bytes): array => ['png' => null, 'failure' => 'too_large'],
            static fn (string $bytes): ?string => null,
        );

        self::assertSame(['text' => null, 'failure' => 'too_large'], $service->inspectPdf('%PDF-1.7'));
    }

    public function test_pdf_ocr_reports_tesseract_without_text(): void
    {
        $service = new EaReceiptOcrService(
            static fn (string $bytes): ?string => null,
            static fn (string $bytes): array => ['png' => "\x89PNG raster", 'failure' => null],
            static fn (string $bytes): ?string => null,
        );

        self::assertSame(['text' => null, 'failure' => 'no_text'], $service->inspectPdf('%PDF-1.7'));
    }

    public function test_pdf_ocr_reports_a_missing_ocr_tool_as_environment_failure(): void
    {
        $service = new EaReceiptOcrService(
            static fn (string $bytes): string => throw new RuntimeException('tesseract not installed'),
            static fn (string $bytes): array => ['png' => "\x89PNG raster", 'failure' => null],
            static fn (string $bytes): ?string => null,
        );

        self::assertSame(['text' => null, 'failure' => 'environment'], $service->inspectPdf('%PDF-1.7'));
    }

    public function test_the_pdf_text_command_is_pinned_to_page_one_with_layout(): void
    {
        self::assertSame([
            'pdftotext',
            '-layout',
            '-f', '1',
            '-l', '1',
            '-',
            '-',
        ], EaReceiptOcrService::layoutTextCommand());
    }

    public function test_pdf_raster_command_is_pinned_to_page_one_png_and_one_scale(): void
    {
        self::assertSame([
            'pdftoppm',
            '-f', '1',
            '-l', '1',
            '-scale-to', '3000',
            '-png',
            '-singlefile',
            '-',
            '/tmp/ea-ocr-abc',
        ], EaReceiptOcrService::rasterCommand('/tmp/ea-ocr-abc'));
    }

    public function test_pdf_raster_output_path_is_the_single_png_file(): void
    {
        self::assertSame('/tmp/ea-ocr-abc.png', EaReceiptOcrService::rasterOutputPath('/tmp/ea-ocr-abc'));
    }

    public function test_raster_file_result_reads_a_small_png(): void
    {
        $path = tempnam(sys_get_temp_dir(), 'ea-ocr-unit-');
        self::assertIsString($path);
        file_put_contents($path, "\x89PNG klein");

        try {
            self::assertSame(['png' => "\x89PNG klein", 'failure' => null], EaReceiptOcrService::rasterFileResult($path));
        } finally {
            @unlink($path);
        }
    }

    public function test_raster_file_result_reports_a_missing_png_as_raster_failure(): void
    {
        self::assertSame([
            'png' => null,
            'failure' => 'raster',
        ], EaReceiptOcrService::rasterFileResult('/nonexistent/ea-ocr.png'));
    }

    public function test_raster_file_result_rejects_a_raster_above_the_cap_as_too_large(): void
    {
        $path = tempnam(sys_get_temp_dir(), 'ea-ocr-unit-');
        self::assertIsString($path);
        $handle = fopen($path, 'wb');
        self::assertIsResource($handle);
        ftruncate($handle, EaReceiptOcrService::MAX_RASTER_BYTES + 1);
        fclose($handle);

        try {
            self::assertSame([
                'png' => null,
                'failure' => 'too_large',
            ], EaReceiptOcrService::rasterFileResult($path));
        } finally {
            @unlink($path);
        }
    }

    public function test_small_raster_is_grayscaled_and_upscaled_by_four(): void
    {
        if (! function_exists('imagecreatetruecolor') || ! function_exists('imagesetpixel')
            || ! function_exists('imagecolorat') || ! function_exists('imagepng')) {
            self::markTestSkipped('GD not available');
        }

        $image = imagecreatetruecolor(100, 80);
        imagefill($image, 0, 0, imagecolorallocate($image, 255, 255, 255));
        imagesetpixel($image, 10, 10, imagecolorallocate($image, 200, 100, 50));
        ob_start();
        imagepng($image);
        $png = (string) ob_get_clean();

        $prepared = EaReceiptOcrService::prepareRasterForOcr($png);
        $size = getimagesizefromstring($prepared);
        self::assertIsArray($size);
        self::assertSame(400, $size[0]);
        self::assertSame(320, $size[1]);

        $decoded = imagecreatefromstring($prepared);
        self::assertInstanceOf(GdImage::class, $decoded);
        $sample = imagecolorat($decoded, 40, 40);
        $red = ($sample >> 16) & 0xFF;
        $green = ($sample >> 8) & 0xFF;
        $blue = $sample & 0xFF;
        self::assertSame($red, $green);
        self::assertSame($green, $blue);
        self::assertNotSame(0xFFFFFF, $sample);
    }

    public function test_a_raster_whose_upscale_would_exceed_the_output_pixel_cap_is_unchanged(): void
    {
        if (! function_exists('imagecreatetruecolor') || ! function_exists('imagepng')) {
            self::markTestSkipped('GD not available');
        }

        // 1999×1001 → factor 2 would be 8,003,996 px (> 8,000,000), so no
        // grayscale conversion or rescaling happens at all.
        $image = imagecreatetruecolor(1999, 1001);
        imagefill($image, 0, 0, imagecolorallocate($image, 200, 100, 50));
        ob_start();
        imagepng($image);
        $png = (string) ob_get_clean();

        self::assertSame($png, EaReceiptOcrService::prepareRasterForOcr($png));
    }

    public function test_a_raster_with_a_longest_edge_of_2000_or_more_is_unchanged(): void
    {
        if (! function_exists('imagecreatetruecolor') || ! function_exists('imagepng')) {
            self::markTestSkipped('GD not available');
        }

        $image = imagecreatetruecolor(2100, 20);
        ob_start();
        imagepng($image);
        $png = (string) ob_get_clean();

        self::assertSame($png, EaReceiptOcrService::prepareRasterForOcr($png));
    }

    public function test_invalid_bytes_are_returned_unchanged(): void
    {
        $bytes = 'kein Bild';

        self::assertSame($bytes, EaReceiptOcrService::prepareRasterForOcr($bytes));
    }
}
