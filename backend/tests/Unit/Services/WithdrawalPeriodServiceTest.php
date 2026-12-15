<?php

declare(strict_types=1);

namespace Tests\Unit\Services;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Services\Contract\WithdrawalPeriodService;
use App\Support\AustrianHolidays;
use App\Support\ContractLegalClassification;
use Carbon\CarbonImmutable;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * § 902 Abs. 1 ABGB: the day of the triggering event is not counted, so the
 * period ends at `signed_at + 14 days`.
 *
 * § 903 ABGB: only a Sunday or a recognised public holiday moves the deadline
 * to the next working day. Saturday is a working day and does not move.
 */
final class WithdrawalPeriodServiceTest extends TestCase
{
    private WithdrawalPeriodService $service;

    protected function setUp(): void
    {
        parent::setUp();

        $this->service = new WithdrawalPeriodService(new AustrianHolidays);
    }

    public function test_period_ends_fourteen_days_after_conclusion(): void
    {
        // 2026-10-17 is a Saturday; +14 days is Saturday 2026-10-31, which
        // must stay a Saturday (§ 903 ABGB does not move weekends in general).
        $window = $this->window('2026-10-17 10:00:00');

        $this->assertNotNull($window);
        $this->assertSame('2026-10-17', $window['starts_at']->format('Y-m-d'));
        $this->assertSame('2026-10-31', $window['ends_at']->format('Y-m-d'));
        $this->assertSame('Sat', $window['ends_at']->format('D'));
        $this->assertFalse($window['extended']);
    }

    public function test_last_day_counts_until_the_end_of_the_day(): void
    {
        $window = $this->window('2026-10-17 10:00:00');

        $this->assertNotNull($window);
        $this->assertSame('23:59:59', $window['ends_at']->format('H:i:s'));
    }

    /**
     * @return array<string, array{string, string}>
     */
    public static function rollForwardCases(): array
    {
        return [
            // Nationalfeiertag on a Monday (not a Sunday) still moves.
            'national holiday 26.10.2026' => ['2026-10-12 09:00:00', '2026-10-27'],
            // Allerheiligen 1.11.2026 is a Sunday: 2.11.2026 is the deadline.
            'all saints sunday 01.11.2026' => ['2026-10-18 09:00:00', '2026-11-02'],
            // 25.12.2026 Friday, 26.12. Saturday, 27.12. Sunday → Monday.
            'christmas chain 2026' => ['2026-12-11 09:00:00', '2026-12-28'],
        ];
    }

    #[DataProvider('rollForwardCases')]
    public function test_sunday_and_holiday_end_roll_to_the_next_working_day(string $signedAt, string $expectedEnd): void
    {
        $window = $this->window($signedAt);

        $this->assertNotNull($window);
        $this->assertSame($expectedEnd, $window['ends_at']->format('Y-m-d'));
        $this->assertNotSame('Sun', $window['ends_at']->format('D'));
        $this->assertFalse((new AustrianHolidays)->isHoliday($window['ends_at']));
    }

    /**
     * Every one of the thirteen Feiertagsruhegesetz holidays that can be the
     * last day must move the deadline. The signed date is chosen so that
     * `signed + 14 days` falls exactly on the holiday.
     *
     * @return array<string, array{string, string}>
     */
    public static function allThirteenHolidays(): array
    {
        return [
            'Neujahr 01.01.' => ['2026-01-01', '2026-01-02'],
            'Heilige Drei Könige 06.01.' => ['2026-01-06', '2026-01-07'],
            'Ostermontag 06.04.' => ['2026-04-06', '2026-04-07'],
            'Staatsfeiertag 01.05.' => ['2026-05-01', '2026-05-02'],
            'Christi Himmelfahrt 14.05.' => ['2026-05-14', '2026-05-15'],
            'Pfingstmontag 25.05.' => ['2026-05-25', '2026-05-26'],
            'Fronleichnam 04.06.' => ['2026-06-04', '2026-06-05'],
            'Mariä Himmelfahrt 15.08.' => ['2026-08-15', '2026-08-17'],
            'Nationalfeiertag 26.10.' => ['2026-10-26', '2026-10-27'],
            'Allerheiligen 01.11.' => ['2026-11-01', '2026-11-02'],
            'Mariä Empfängnis 08.12.' => ['2026-12-08', '2026-12-09'],
            'Christtag 25.12.' => ['2026-12-25', '2026-12-28'],
            'Stefanitag 26.12.' => ['2026-12-26', '2026-12-28'],
        ];
    }

    #[DataProvider('allThirteenHolidays')]
    public function test_every_statutory_holiday_moves_the_deadline(string $holiday, string $expectedEnd): void
    {
        $holidayDate = CarbonImmutable::parse($holiday, 'Europe/Vienna');
        $signedAt = $holidayDate->subDays(14)->setTime(9, 0);

        $window = $this->window($signedAt->format('Y-m-d H:i:s'));

        $this->assertNotNull($window);
        $this->assertSame($expectedEnd, $window['ends_at']->format('Y-m-d'));
        $this->assertNotSame($holidayDate->format('Y-m-d'), $window['ends_at']->format('Y-m-d'));
        $this->assertFalse((new AustrianHolidays)->isHoliday($window['ends_at']));
        $this->assertNotSame('Sun', $window['ends_at']->format('D'));
    }

    public function test_missing_instruction_extends_the_period_to_twelve_months_and_fourteen_days(): void
    {
        // § 12 Abs. 1 FAGG. 2026-01-10 + 12 months + 14 days = 2027-01-24,
        // a Sunday, so 2027-01-25 is the deadline.
        $window = $this->window('2026-01-10 12:00:00', instructionDelivered: false);

        $this->assertNotNull($window);
        $this->assertTrue($window['extended']);
        $this->assertSame('2027-01-25', $window['ends_at']->format('Y-m-d'));
    }

    public function test_instruction_delivered_after_the_signature_restarts_fourteen_days_from_delivery(): void
    {
        // § 12 Abs. 2 FAGG: delivery after conclusion gives a fresh period.
        // 2026-10-25 + 14 days = 2026-11-08, a Sunday → Monday 2026-11-09.
        $window = $this->window(
            '2026-10-20 09:00:00',
            deliveredAt: CarbonImmutable::parse('2026-10-25 08:00:00', 'Europe/Vienna'),
        );

        $this->assertNotNull($window);
        $this->assertSame('2026-11-09', $window['ends_at']->format('Y-m-d'));
        $this->assertTrue($window['extended']);
    }

    public function test_delivery_after_twelve_months_starts_no_new_fourteen_day_period(): void
    {
        // § 12 Abs. 2 FAGG only restarts inside the twelve-month window. The
        // extended deadline stays even when the instruction arrives later.
        $window = $this->window(
            '2026-01-10 12:00:00',
            deliveredAt: CarbonImmutable::parse('2027-02-01 08:00:00', 'Europe/Vienna'),
        );

        $this->assertNotNull($window);
        $this->assertTrue($window['extended']);
        $this->assertSame('2027-01-25', $window['ends_at']->format('Y-m-d'));
    }

    public function test_business_contract_has_no_withdrawal_period(): void
    {
        $this->assertNull($this->window('2026-10-17 10:00:00', classification: ContractLegalClassification::BUSINESS));
    }

    public function test_consumer_contract_with_a_statutory_exclusion_has_no_withdrawal_period(): void
    {
        $this->assertNull($this->window(
            '2026-10-17 10:00:00',
            classification: ContractLegalClassification::CONSUMER_NO_WITHDRAWAL,
        ));
    }

    public function test_unsigned_signer_has_no_withdrawal_period(): void
    {
        $contract = $this->contract(ContractLegalClassification::CONSUMER_DISTANCE);
        $signer = new ContractSigner;
        $signer->forceFill(['signed_at' => null]);

        $this->assertNull($this->service->window($contract, $signer));
    }

    public function test_open_premises_consumer_contract_keeps_the_withdrawal_right(): void
    {
        $window = $this->window('2026-10-17 10:00:00', classification: ContractLegalClassification::CONSUMER_OFF_PREMISES);

        $this->assertNotNull($window);
        $this->assertSame('2026-10-31', $window['ends_at']->format('Y-m-d'));
    }

    public function test_legacy_boolean_classification_is_resolved(): void
    {
        $contract = new Contract;
        $contract->forceFill([
            'legal_classification' => null,
            'is_consumer_contract' => true,
        ]);

        $signer = new ContractSigner;
        $signer->forceFill([
            'signed_at' => CarbonImmutable::parse('2026-10-17 10:00:00', 'Europe/Vienna'),
            'withdrawal_instruction_delivered_at' => CarbonImmutable::parse('2026-10-17 10:00:00', 'Europe/Vienna'),
        ]);

        $window = $this->service->window($contract, $signer);

        $this->assertNotNull($window);
        $this->assertSame('2026-10-31', $window['ends_at']->format('Y-m-d'));
    }

    /**
     * @return array{starts_at: CarbonImmutable, ends_at: CarbonImmutable, extended: bool}|null
     */
    private function window(
        string $signedAt,
        ?CarbonImmutable $deliveredAt = null,
        string $classification = ContractLegalClassification::CONSUMER_DISTANCE,
        bool $instructionDelivered = true,
    ): ?array {
        $signed = CarbonImmutable::parse($signedAt, 'Europe/Vienna');
        $effectiveDelivery = $instructionDelivered ? ($deliveredAt ?? $signed) : null;

        $contract = $this->contract($classification);

        $signer = new ContractSigner;
        $signer->forceFill([
            'signed_at' => $signed,
            'withdrawal_instruction_delivered_at' => $effectiveDelivery,
        ]);

        return $this->service->window($contract, $signer);
    }

    private function contract(string $classification): Contract
    {
        $contract = new Contract;
        $contract->forceFill([
            'legal_classification' => $classification,
            'is_consumer_contract' => $classification !== ContractLegalClassification::BUSINESS,
        ]);

        return $contract;
    }
}
