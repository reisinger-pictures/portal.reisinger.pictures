<?php

declare(strict_types=1);

namespace App\Services\Contract;

use App\Models\Contract;
use App\Models\ContractSigner;
use App\Support\AustrianHolidays;
use App\Support\ContractLegalClassification;
use Carbon\CarbonImmutable;

/**
 * Withdrawal period of one signer under the Austrian FAGG.
 *
 * Sources:
 *  - § 902 Abs. 1 ABGB: the day on which the event that starts the period
 *    falls is not counted, so the period ends at `signed_at + 14 days`.
 *  - § 903 ABGB: when the last day is a Sunday or a recognised public holiday,
 *    the next working day takes its place. A Saturday is a working day and
 *    therefore does **not** move the deadline.
 *  - § 12 Abs. 1 FAGG: without a delivered instruction the period is extended
 *    to twelve months and fourteen days.
 *  - § 12 Abs. 2 FAGG: an instruction delivered after the conclusion restarts
 *    a fourteen-day period from delivery.
 *
 * The period is never shortened. Rolling a Sunday/holiday deadline forward is
 * deliberately consumer-favourable and matches § 903 ABGB; no case in this
 * service moves a deadline backwards.
 */
final class WithdrawalPeriodService
{
    private const DAYS = 14;

    private const EXTENDED_MONTHS = 12;

    public function __construct(private AustrianHolidays $holidays) {}

    /**
     * @return array{starts_at: CarbonImmutable, ends_at: CarbonImmutable, extended: bool}|null
     */
    public function window(Contract $contract, ContractSigner $signer): ?array
    {
        $classification = ContractLegalClassification::resolve(
            $contract->legal_classification,
            (bool) $contract->is_consumer_contract,
        );

        if (! ContractLegalClassification::hasWithdrawalRight($classification)) {
            return null;
        }

        if ($signer->signed_at === null) {
            return null;
        }

        $start = CarbonImmutable::instance($signer->signed_at)->setTimezone('Europe/Vienna');

        // The instruction is delivered per signer. The contract column is only
        // a first-delivery summary and never a period source.
        $deliveredAt = $signer->withdrawal_instruction_delivered_at;
        $delivered = $deliveredAt === null
            ? null
            : CarbonImmutable::instance($deliveredAt)->setTimezone('Europe/Vienna');

        // The last day counts in full: a deadline displayed as "02.11." must
        // still accept a declaration during 02.11. (§ 902 Abs. 1 ABGB).
        $end = $start->addDays(self::DAYS)->endOfDay();
        $extended = false;

        if ($delivered === null) {
            // § 12 Abs. 1 FAGG: twelve months and fourteen days.
            $end = $start->addMonthsNoOverflow(self::EXTENDED_MONTHS)->addDays(self::DAYS)->endOfDay();
            $extended = true;
        } elseif ($delivered->isAfter($start)) {
            // § 12 Abs. 2 FAGG: a delivery after conclusion restarts fourteen
            // days from delivery, but only inside the twelve-month window. A
            // later delivery starts no new period; the extended deadline stays.
            $restartLimit = $start->addMonthsNoOverflow(self::EXTENDED_MONTHS);
            $end = $delivered->lessThanOrEqualTo($restartLimit)
                ? $delivered->addDays(self::DAYS)->endOfDay()
                : $start->addMonthsNoOverflow(self::EXTENDED_MONTHS)->addDays(self::DAYS)->endOfDay();
            $extended = true;
        }

        return [
            'starts_at' => $start,
            'ends_at' => $this->rollForward($end),
            'extended' => $extended,
        ];
    }

    /**
     * § 903 ABGB: only a Sunday or a Feiertagsruhegesetz holiday moves the
     * deadline to the next working day. A Saturday stays a Saturday.
     */
    private function rollForward(CarbonImmutable $end): CarbonImmutable
    {
        while ($end->isSunday() || $this->holidays->isHoliday($end)) {
            $end = $end->addDay();
        }

        return $end;
    }
}
