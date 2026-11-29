<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Services\Ea\EaReceiptOcrService;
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

    public function test_hints_extract_receipt_date_and_last_amount(): void
    {
        $text = "Musterfirma\nBeleg Nr: R-2026-42\n15.05.2026\nZwischensumme 10,00 €\nGesamt 1.234,56 €";

        self::assertSame([
            'receipt_no' => 'R-2026-42',
            'date' => '2026-05-15',
            'amount_cents' => 123456,
        ], $this->service->hints($text));
    }

    public function test_hints_are_all_null_without_matches(): void
    {
        self::assertSame([
            'receipt_no' => null,
            'date' => null,
            'amount_cents' => null,
        ], $this->service->hints('keine strukturierten Daten'));
    }

    public function test_hints_ignore_an_impossible_date(): void
    {
        self::assertNull($this->service->hints('31.02.2026')['date']);
    }

    public function test_a_fake_runner_receives_the_original_bytes(): void
    {
        $service = new EaReceiptOcrService(static fn (string $bytes): string => 'Beleg Nr: '.bin2hex(substr($bytes, 0, 3)));

        self::assertSame(
            ['receipt_no' => '89504E', 'date' => null, 'amount_cents' => null],
            $service->hints($service->recognise("\x89PNG...") ?? ''),
        );
    }

    public function test_pdf_ocr_rasterises_first_and_feeds_the_tesseract_runner_with_png_bytes(): void
    {
        $seen = [];

        $service = new EaReceiptOcrService(
            static function (string $bytes) use (&$seen): string {
                $seen['runner'] = $bytes;

                return "Beleg Nr: R-PDF-7\n02.06.2026\nGesamt 42,50 €";
            },
            static function (string $bytes) use (&$seen): array {
                $seen['rasteriser'] = $bytes;

                return ['png' => "\x89PNG raster page 1", 'failure' => null];
            },
        );

        $text = $service->recognisePdf('%PDF-1.7 seite eins');

        self::assertSame('%PDF-1.7 seite eins', $seen['rasteriser']);
        self::assertSame("\x89PNG raster page 1", $seen['runner']);
        self::assertSame([
            'receipt_no' => 'R-PDF-7',
            'date' => '2026-06-02',
            'amount_cents' => 4250,
        ], $service->hints($text ?? ''));
    }

    public function test_pdf_ocr_returns_null_when_the_pdf_cannot_be_rasterised(): void
    {
        $runnerCalled = false;

        $service = new EaReceiptOcrService(
            static function (string $bytes) use (&$runnerCalled): string {
                $runnerCalled = true;

                return 'should not run';
            },
            static fn (string $bytes): array => ['png' => null, 'failure' => 'raster'],
        );

        self::assertNull($service->recognisePdf('%PDF-1.7 verschlüsselt'));
        self::assertFalse($runnerCalled);
        self::assertSame(['text' => null, 'failure' => 'raster'], $service->inspectPdf('%PDF-1.7 verschlüsselt'));
    }

    public function test_pdf_ocr_returns_null_when_tesseract_produces_no_text(): void
    {
        $service = new EaReceiptOcrService(
            static fn (string $bytes): ?string => null,
            static fn (string $bytes): array => ['png' => "\x89PNG raster", 'failure' => null],
        );

        self::assertNull($service->recognisePdf('%PDF-1.7'));
        self::assertSame(['text' => null, 'failure' => 'no_text'], $service->inspectPdf('%PDF-1.7'));
    }

    public function test_inspect_pdf_reports_a_missing_ocr_tool_as_environment_failure(): void
    {
        $service = new EaReceiptOcrService(
            static fn (string $bytes): string => throw new RuntimeException('tesseract not installed'),
            static fn (string $bytes): array => ['png' => "\x89PNG raster", 'failure' => null],
        );

        self::assertSame(['text' => null, 'failure' => 'environment'], $service->inspectPdf('%PDF-1.7'));
        self::assertNull($service->recognisePdf('%PDF-1.7'));
    }

    public function test_inspect_pdf_propagates_a_too_large_raster(): void
    {
        $service = new EaReceiptOcrService(
            static fn (string $bytes): string => 'unreachable',
            static fn (string $bytes): array => ['png' => null, 'failure' => 'too_large'],
        );

        self::assertSame(['text' => null, 'failure' => 'too_large'], $service->inspectPdf('%PDF-1.7'));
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
}
