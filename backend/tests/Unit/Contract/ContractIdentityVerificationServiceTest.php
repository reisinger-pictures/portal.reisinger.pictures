<?php

declare(strict_types=1);

namespace Tests\Unit\Contract;

use App\Services\Contract\ContractIdentityVerificationService;
use App\Services\Ea\EaReceiptOcrService;
use Carbon\CarbonImmutable;
use PHPUnit\Framework\TestCase;
use RuntimeException;

final class ContractIdentityVerificationServiceTest extends TestCase
{
    private ContractIdentityVerificationService $service;

    protected function setUp(): void
    {
        parent::setUp();
        $this->service = new ContractIdentityVerificationService;
    }

    public function test_verified_result_for_normalized_hyphenated_name_and_german_date(): void
    {
        $ocr = $this->imageOcr("ANNA-MARIA MÜLLER-SCHMIDT\nGeburtsdatum: 15.05.1990\n");

        $result = $this->service->verify(
            $ocr,
            'image-bytes',
            'image/png',
            'änna mária müller-schmidt',
            $this->reference(),
        );

        $this->assertSame('verified', $result['status']);
        $this->assertNull($result['reason']);
        $this->assertTrue($result['name_matches']);
        $this->assertTrue($result['birthdate_valid']);
        $this->assertTrue($result['age_ok']);
    }

    public function test_name_mismatch_is_typed_and_keeps_valid_birthdate_flags(): void
    {
        $ocr = $this->imageOcr("Bernd Schmidt\nGeburtsdatum: 15.05.1990\n");

        $result = $this->service->verify($ocr, 'bytes', 'image/jpeg', 'Anna Schmidt', $this->reference());

        $this->assertSame('rejected', $result['status']);
        $this->assertSame('name_mismatch', $result['reason']);
        $this->assertFalse($result['name_matches']);
        $this->assertTrue($result['birthdate_valid']);
        $this->assertTrue($result['age_ok']);
    }

    public function test_missing_birthdate_is_birthdate_invalid(): void
    {
        $ocr = $this->imageOcr("Anna Schmidt\nAusweis ohne Datum");

        $result = $this->service->verify($ocr, 'bytes', 'image/png', 'Anna Schmidt', $this->reference());

        $this->assertSame('rejected', $result['status']);
        $this->assertSame('birthdate_invalid', $result['reason']);
        $this->assertTrue($result['name_matches']);
        $this->assertFalse($result['birthdate_valid']);
        $this->assertFalse($result['age_ok']);
    }

    public function test_underage_date_is_underage_not_birthdate_invalid(): void
    {
        $text = 'Anna Schmidt Geburtsdatum 15.05.'.($this->reference()->year - 17);
        $ocr = $this->imageOcr($text);

        $result = $this->service->verify($ocr, 'bytes', 'image/png', 'Anna Schmidt', $this->reference());

        $this->assertSame('rejected', $result['status']);
        $this->assertSame('underage', $result['reason']);
        $this->assertTrue($result['birthdate_valid']);
        $this->assertFalse($result['age_ok']);
    }

    public function test_mrz_birthdate_and_check_digit_are_accepted(): void
    {
        $text = "P<UTEST<<ANNA<<<<<<<<<<<<<<<<<<<<<<<<<<\nUT8504021D<<<<<<<<<<<<<<<<<<<<<<<<<3001019\nGeburtsdatum 01.01.1990";
        $ocr = $this->imageOcr($text);

        $result = $this->service->verify($ocr, 'bytes', 'image/png', 'Anna', $this->reference());

        $this->assertSame('verified', $result['status']);
        $this->assertTrue($result['birthdate_valid']);
    }

    public function test_expiry_date_rules_out_a_later_birthdate_candidate(): void
    {
        // Both dates are named birthdates; the earlier one is after the
        // document expiry, so no plausible birthdate remains.
        $ocr = $this->imageOcr("Anna\nGeburtsdatum 02.04.1989\nGeburtsdatum 02.04.1991\nAblaufdatum 01.01.1988");

        $result = $this->service->verify($ocr, 'bytes', 'image/png', 'Anna', $this->reference());

        $this->assertSame('rejected', $result['status']);
        $this->assertSame('birthdate_invalid', $result['reason']);
    }

    public function test_failing_ocr_runner_yields_environment_reason(): void
    {
        $ocr = new EaReceiptOcrService(static function (string $bytes): string {
            throw new RuntimeException('x');
        });

        $result = $this->service->verify($ocr, 'bytes', 'image/png', 'Anna', $this->reference());

        $this->assertSame('rejected', $result['status']);
        $this->assertSame('environment', $result['reason']);
        $this->assertFalse($result['name_matches']);
        $this->assertFalse($result['birthdate_valid']);
    }

    public function test_no_text_and_pdf_raster_reasons_are_passed_through(): void
    {
        $noText = new EaReceiptOcrService(static fn (string $bytes): ?string => null);
        $raster = new EaReceiptOcrService(
            null,
            static fn (string $bytes): array => ['png' => null, 'failure' => 'raster'],
            static fn (string $bytes): ?string => null,
        );

        $this->assertSame('no_text', $this->service->verify($noText, 'bytes', 'image/png', 'Anna', $this->reference())['reason']);
        $this->assertSame('raster', $this->service->verify($raster, 'bytes', 'application/pdf', 'Anna', $this->reference())['reason']);
    }

    public function test_pdf_text_extractor_result_is_used_without_a_real_binary(): void
    {
        $ocr = new EaReceiptOcrService(
            null,
            null,
            static fn (string $bytes): string => "Anna\nGeburtsdatum 15.05.1990",
        );

        $result = $this->service->verify($ocr, 'pdf-bytes', 'application/pdf', 'Anna', $this->reference());

        $this->assertSame('verified', $result['status']);
    }

    private function imageOcr(string $text): EaReceiptOcrService
    {
        return new EaReceiptOcrService(static fn (string $bytes): string => $text);
    }

    private function reference(): CarbonImmutable
    {
        return CarbonImmutable::create(2026, 12, 8, 12, 0, 0, 'UTC');
    }
}
