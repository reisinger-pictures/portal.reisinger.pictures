<?php

declare(strict_types=1);

namespace Tests\Unit\Contract;

use App\Services\Contract\ContractIdentityVerificationService;
use App\Services\Ea\EaReceiptOcrService;
use Carbon\CarbonImmutable;
use PHPUnit\Framework\Attributes\DataProvider;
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

    public function test_surname_first_order_and_labels_are_verified(): void
    {
        $ocr = $this->imageOcr("MUSTERMANN\nMAX\nGeburtsdatum: 31.12.1999");

        $result = $this->service->verify($ocr, 'image-bytes', 'image/jpeg', 'Max Mustermann', $this->reference());

        $this->assertSame('verified', $result['status']);
        $this->assertNull($result['reason']);
        $this->assertTrue($result['name_matches']);
        $this->assertTrue($result['birthdate_valid']);
        $this->assertTrue($result['age_ok']);
    }

    public function test_mrz_prefix_and_ocr_c_artifact_match_long_signer_tokens(): void
    {
        $ocr = $this->imageOcr("PPAUTMUSTERMANN<<CMAXIMILIAN<<<<\nGeburtsdatum: 31.12.1999");

        $result = $this->service->verify($ocr, 'image-bytes', 'image/jpeg', 'Maximilian Mustermann', $this->reference());

        $this->assertSame('verified', $result['status']);
        $this->assertTrue($result['name_matches']);
        $this->assertTrue($result['birthdate_valid']);
        $this->assertTrue($result['age_ok']);
    }

    public function test_mrz_prefix_matches_surname_with_an_exact_short_given_name(): void
    {
        $ocr = $this->imageOcr("PPAUTMUSTERMANN<<MAX<<<<\nGeburtsdatum: 31.12.1999");

        $result = $this->service->verify($ocr, 'image-bytes', 'image/jpeg', 'Max Mustermann', $this->reference());

        $this->assertSame('verified', $result['status']);
        $this->assertTrue($result['name_matches']);
        $this->assertTrue($result['birthdate_valid']);
        $this->assertTrue($result['age_ok']);
    }

    public function test_a_longer_ocr_given_name_does_not_match_a_short_signer_token(): void
    {
        $ocr = $this->imageOcr("Maximilian Mustermann\nGeburtsdatum: 31.12.1999");

        $result = $this->service->verify($ocr, 'image-bytes', 'image/jpeg', 'Max Mustermann', $this->reference());

        $this->assertSame('rejected', $result['status']);
        $this->assertSame('name_mismatch', $result['reason']);
        $this->assertFalse($result['name_matches']);
        $this->assertTrue($result['birthdate_valid']);
        $this->assertTrue($result['age_ok']);
    }

    public function test_a_missing_given_name_does_not_match(): void
    {
        $ocr = $this->imageOcr("MUSTERMANN\nGeburtsdatum: 31.12.1999");

        $result = $this->service->verify($ocr, 'image-bytes', 'image/jpeg', 'Max Mustermann', $this->reference());

        $this->assertSame('rejected', $result['status']);
        $this->assertSame('name_mismatch', $result['reason']);
        $this->assertFalse($result['name_matches']);
    }

    public function test_field_labels_are_not_name_match_sources(): void
    {
        $ocr = $this->imageOcr("NAME\nSURNAME\nVORNAMEN / GIVEN NAMES\nNACHNAME\nGeburtsdatum: 31.12.1999");

        $result = $this->service->verify($ocr, 'image-bytes', 'image/jpeg', 'Name Surname', $this->reference());

        $this->assertSame('rejected', $result['status']);
        $this->assertSame('name_mismatch', $result['reason']);
        $this->assertFalse($result['name_matches']);
        $this->assertTrue($result['birthdate_valid']);
        $this->assertTrue($result['age_ok']);
    }

    public function test_one_ocr_token_cannot_satisfy_a_repeated_signer_token(): void
    {
        $ocr = $this->imageOcr("Max\nGeburtsdatum: 31.12.1999");

        $result = $this->service->verify($ocr, 'image-bytes', 'image/jpeg', 'Max Max', $this->reference());

        $this->assertSame('rejected', $result['status']);
        $this->assertSame('name_mismatch', $result['reason']);
        $this->assertFalse($result['name_matches']);
        $this->assertTrue($result['birthdate_valid']);
        $this->assertTrue($result['age_ok']);
    }

    #[DataProvider('birthdateNotationCases')]
    public function test_additional_birthdate_notations_are_verified(string $text): void
    {
        $ocr = $this->imageOcr($text);

        $result = $this->service->verify($ocr, 'image-bytes', 'image/jpeg', 'Max Mustermann', $this->reference());

        $this->assertSame('verified', $result['status']);
        $this->assertNull($result['reason']);
        $this->assertTrue($result['name_matches']);
        $this->assertTrue($result['birthdate_valid']);
        $this->assertTrue($result['age_ok']);
    }

    /** @return array<string, array{0: string}> */
    public static function birthdateNotationCases(): array
    {
        return [
            'slash long date' => ["Max Mustermann\nGeburtsdatum: 31/12/1999"],
            'spaced dots' => ["Max Mustermann\nGeburtsdatum: 31. 12. 1999"],
            'spaced hyphens' => ["Max Mustermann\nGeburtsdatum: 31 - 12 - 1999"],
            'iso hyphens' => ["Max Mustermann\nGeburtsdatum: 1999-12-31"],
            'iso slashes' => ["Max Mustermann\nGeburtsdatum: 1999/12/31"],
            'two digit slash' => ["Max Mustermann\nGeburtsdatum: 31/12/99"],
            'german month name' => ["Max Mustermann\nGeburtsdatum: 31. Dezember 1999"],
            'german month abbreviation' => ["Max Mustermann\n31 DEZ 1999"],
            'german janner' => ["Max Mustermann\n31. Jänner 1999"],
            'english month name' => ["Max Mustermann\n31 December 1999"],
            'english month abbreviation' => ["Max Mustermann\n31 Dec 1999"],
        ];
    }

    public function test_impossible_dates_in_the_new_notations_stay_birthdate_invalid(): void
    {
        foreach ([
            "Max Mustermann\nGeburtsdatum: 31/02/1999",
            "Max Mustermann\nGeburtsdatum: 31. Februar 1999",
            "Max Mustermann\nGeburtsdatum: 1999-02-31",
        ] as $text) {
            $result = $this->service->verify($this->imageOcr($text), 'bytes', 'image/jpeg', 'Max Mustermann', $this->reference());

            $this->assertSame('rejected', $result['status'], $text);
            $this->assertSame('birthdate_invalid', $result['reason'], $text);
            $this->assertTrue($result['name_matches'], $text);
            $this->assertFalse($result['birthdate_valid'], $text);
            $this->assertFalse($result['age_ok'], $text);
        }
    }

    public function test_labeled_expiry_exclusion_also_works_with_slash_notation(): void
    {
        $ocr = $this->imageOcr("Max Mustermann\nGeburtsdatum: 31/12/1999\nAblaufdatum: 31/12/1988");

        $result = $this->service->verify($ocr, 'bytes', 'image/jpeg', 'Max Mustermann', $this->reference());

        $this->assertSame('rejected', $result['status']);
        $this->assertSame('birthdate_invalid', $result['reason']);
        $this->assertTrue($result['name_matches']);
    }

    #[DataProvider('earliestLabeledExpiryCases')]
    public function test_earliest_labeled_expiry_wins_across_mixed_notations(string $text): void
    {
        $result = $this->service->verify($this->imageOcr($text), 'bytes', 'image/jpeg', 'Max Mustermann', $this->reference());

        $this->assertSame('rejected', $result['status'], $text);
        $this->assertSame('birthdate_invalid', $result['reason'], $text);
        $this->assertTrue($result['name_matches'], $text);
    }

    /** @return array<string, array{0: string}> */
    public static function earliestLabeledExpiryCases(): array
    {
        return [
            'day-first before ISO' => ["Max Mustermann\nGeburtsdatum: 31.12.1999\nAblaufdatum: 31/12/1988\nGültig bis: 2034-12-31"],
            'ISO before day-first' => ["Max Mustermann\nGeburtsdatum: 31.12.1999\nGültig bis: 2034-12-31\nAblaufdatum: 31/12/1988"],
            'month name before ISO' => ["Max Mustermann\nGeburtsdatum: 31.12.1999\nAblaufdatum: 31. Dezember 1988\nGültig bis: 2034-12-31"],
        ];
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
